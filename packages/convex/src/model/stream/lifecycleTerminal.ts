import { settleAbortedAskParts } from '@cv/core/utils/ask'
import { settleAbortedYieldParts } from '@cv/core/utils/yield'

import { internal } from '../../_generated/api'
import type { Doc, Id } from '../../_generated/dataModel'
import type { MutationCtx } from '../../_generated/server'
import { settleAbandonedTaskParts } from '../../lib/subagent'
import type {
  FailStreamArgs,
  StreamExecutionArgs,
  StreamState,
} from '../../validators/streams'
import { cleanUpGeneratedAttachments } from '../attachments/files'
import { expireStreamTransfers } from '../attachments/transfers'
import { finishChanges } from '../changes/sets'
import { refreshHistoryContext } from '../chat/notes'
import { handleStreamEnd } from '../chat/scheduling'
import { cancelForStream } from '../mcp/operations/records'
import {
  finalizeTurn,
  getProcessingSegmentRow,
  listSelectedSegments,
  reconcileFinishedLinkPreviews,
  sealSegment,
} from '../messageContents'
import {
  finalizeMessageParts,
  scheduleTitle,
  syncActivity,
  textFromParts,
} from '../messages'
import {
  notificationPreviewFromParts,
  notifyAgentEvent,
} from '../notifications/records'
import { settleStream } from '../notifications/requests'
import { createPlanLinkPart, getBySession as getPlan } from '../plans'
import {
  cancelStreamEvaluations,
  releaseEvaluation,
} from '../promptEvaluation/records'
import { reserveSegmentEvaluation } from '../promptEvaluation/reserve'
import {
  recordTranscriptError,
  settleRun,
  settleStoppedRun,
} from '../tasks/outcomes'
import { releaseCells } from '../workspaceProgram/lifecycle'
import { ownsExecution } from './execution'
import { cleanUpOffloadedOutputs } from './lifecycleCleanup'
import { killSessionJobs } from './lifecycleControl'
import { reserveFollowUp, reserveHandOff } from './lifecycleReservations'
import { honorSoftStop } from './stop'
import { restoreEmptyRetry } from './stoppedRetry'
import { deliverChildReport } from './subagents'
import { resumeAfterThresholdCompaction } from './thresholdCompaction'

/** A stream that has materialized the message it writes into. */
export type OutputStream = Omit<Doc<'streams'>, 'state'> & {
  state: Extract<StreamState, { processingMessageId: Id<'messages'> }>
}

export type CompletionOptions = {
  /** Reserves the active agent's next turn even without unconsumed messages. */
  handOff?: { invokedBy: Id<'users'> }
}

export async function _complete(
  ctx: MutationCtx,
  { streamId, generation }: StreamExecutionArgs,
) {
  const stream = await ctx.db.get(streamId)
  if (!ownsExecution(stream, { streamId, generation })) return
  await completeStream(ctx, stream)
}

/** Finalizes a turn's output and hands the session to whatever comes next. */
export async function completeStream(
  ctx: MutationCtx,
  stream: OutputStream,
  options?: CompletionOptions,
) {
  const streamId = stream._id
  const processingMessageId = stream.state.processingMessageId
  const message = await ctx.db.get(processingMessageId)
  const row = await getProcessingSegmentRow(ctx, stream)
  const parts = row?.parts ?? []
  const resumesInvocation =
    stream.command.kind === 'compact' && !!stream.command.thresholdResume
  if (resumesInvocation) {
    if (await honorSoftStop(ctx, stream)) return
    if (!textFromParts(parts).trim()) {
      await failStream(ctx, stream, 'Compaction produced no summary text')
      return
    }
  }

  // Have the plan survive compaction
  if (stream.command.kind === 'compact') {
    const plan = await getPlan(ctx, stream.sessionId)
    if (plan) parts.push(createPlanLinkPart(plan))
  }

  if (row && message) {
    const segments = await finalizeTurn(ctx, {
      message,
      row,
      parts,
      metadata: row.metadata,
    })
    await recordTranscriptError(ctx, stream.taskRunId, segments)
  } else {
    await ctx.db.patch(processingMessageId, { status: 'done' })
  }

  if (stream.command.kind === 'compact') {
    await refreshHistoryContext(ctx, stream.sessionId)
  }

  let scheduledCompact = false
  if (!resumesInvocation) {
    await discardStream(ctx, streamId)
    scheduledCompact = await handleStreamEnd(ctx, stream, 'complete')
  }

  await reserveSegmentEvaluation(ctx, {
    messageId: processingMessageId,
    invokerId: stream.invokedBy,
    parts,
    version: row?.version ?? 1,
    segmentIndex: row?.segmentIndex ?? 0,
  })

  if (resumesInvocation) {
    await resumeAfterThresholdCompaction(ctx, stream)
    return
  }

  const compactionNeedsFollowUp =
    stream.command.kind === 'compact' && stream.command.followUpAfterCompact
  let followUpReserved = scheduledCompact
  if (stream.command.kind === 'invoke') {
    await syncActivity(ctx, stream.sessionId, parts)
    await scheduleTitle(ctx, stream.sessionId)
    if (!scheduledCompact && !stream.suppressFollowUp) {
      followUpReserved = await reserveFollowUp(ctx, stream)
    }
  } else if (compactionNeedsFollowUp) {
    followUpReserved = await reserveFollowUp(ctx, stream)
  } else if (await isLatestRetry(ctx, stream, message)) {
    // A retry of the newest message becomes the session's tail
    await syncActivity(ctx, stream.sessionId, parts)
    await scheduleTitle(ctx, stream.sessionId)
  }

  if (options?.handOff && !followUpReserved) {
    const { invokedBy } = options.handOff
    followUpReserved = await reserveHandOff(ctx, stream, invokedBy)
  }

  // A finished sub-agent turn reports back to its parent session
  await deliverChildReport(ctx, stream, { kind: 'complete' })

  const successor =
    stream.taskRunId && followUpReserved
      ? await ctx.db
          .query('streams')
          .withIndex('by_sessionId', (q) => q.eq('sessionId', stream.sessionId))
          .first()
      : null
  const endsTask = stream.taskRunId && successor?.taskRunId !== stream.taskRunId
  if (endsTask || !followUpReserved) {
    // Retries may span segments, so preview the selected message version
    const previewParts = message
      ? (await listSelectedSegments(ctx, message)).flatMap((row) => row.parts)
      : parts

    const previewMessage =
      stream.command.kind === 'compact'
        ? 'Compaction finished'
        : notificationPreviewFromParts(previewParts)

    if (stream.taskRunId) {
      const problem =
        message?.metadata?.error || message?.metadata?.toolErrors?.[0]
      await settleRun(
        ctx,
        stream.taskRunId,
        problem ? 'failed' : 'succeeded',
        problem || previewMessage,
      )
    } else {
      await notifyAgentEvent(ctx, {
        sessionId: stream.sessionId,
        agentId: stream.agentId,
        kind: 'turn_completed',
        preview: previewMessage,
        sourceMessageId: stream.state.processingMessageId,
      })
    }
  }

  // Scheduled, not inline: a bad command must not roll back this turn
  await scheduleCommandDrain(ctx, stream.sessionId)
}

/** Gives any command that was waiting on this stream a chance to run. */
export function scheduleCommandDrain(
  ctx: MutationCtx,
  sessionId: Id<'sessions'>,
) {
  return ctx.scheduler.runAfter(0, internal.chat._drainCommandQueue, {
    sessionId,
  })
}

/** True when a 'retry' stream regenerated the session's newest message. */
export async function isLatestRetry(
  ctx: MutationCtx,
  stream: Doc<'streams'>,
  message: Doc<'messages'> | null,
) {
  if (stream.command.kind !== 'retry' || !message) return false

  const newer = await ctx.db
    .query('messages')
    .withIndex('by_sessionId', (q) =>
      q
        .eq('sessionId', stream.sessionId)
        .gt('_creationTime', message._creationTime),
    )
    .first()

  return !newer
}

export async function _fail(ctx: MutationCtx, args: FailStreamArgs) {
  const stream = await ctx.db.get(args.streamId)
  if (!ownsExecution(stream, args)) return
  return failStream(ctx, stream, args.message)
}

/** Settles a current stream from trusted lifecycle maintenance. */
export async function failStream(
  ctx: MutationCtx,
  stream: Doc<'streams'>,
  message: string,
) {
  const streamId = stream._id

  if (stream.state.processingMessageId) {
    const row = await getProcessingSegmentRow(ctx, stream)
    if (row) {
      // Task calls the turn never got to spawn can't report back
      const parts = finalizeMessageParts(
        settleAbandonedTaskParts(row.parts) ?? row.parts,
      )
      await sealSegment(ctx, row, parts, {
        ...row.metadata,
        error: message,
      })
      await reserveSegmentEvaluation(ctx, {
        messageId: row.messageId,
        invokerId: stream.invokedBy,
        parts,
        version: row.version,
        segmentIndex: row.segmentIndex,
      })
    }
    const doc = await ctx.db.get(stream.state.processingMessageId)
    await ctx.db.patch(stream.state.processingMessageId, {
      status: 'done',
      metadata: { ...doc?.metadata, error: message },
    })
    await demoteFailedSummary(ctx, stream)
    if (doc && stream.command.kind !== 'compact') {
      await reconcileFinishedLinkPreviews(ctx, { ...doc, status: 'done' })
    }
  }

  await discardStream(ctx, streamId)

  await handleStreamEnd(ctx, stream, 'failed')

  if (stream.taskRunId) {
    await settleRun(ctx, stream.taskRunId, 'failed', message)
  } else {
    await notifyAgentEvent(ctx, {
      sessionId: stream.sessionId,
      agentId: stream.agentId,
      kind: 'turn_error',
      sourceMessageId: stream.state.processingMessageId,
    })
  }

  // A failed sub-agent still reports back so the parent can react
  await deliverChildReport(ctx, stream, { kind: 'failed', message })

  await scheduleCommandDrain(ctx, stream.sessionId)
}

export async function _finalizeStopped(
  ctx: MutationCtx,
  { streamId }: { streamId: Id<'streams'> },
) {
  const stream = await ctx.db.get(streamId)
  if (!stream || stream.state.phase !== 'stopping') return

  await settleStoppedRun(ctx, stream.taskRunId)

  // Turn stopped before it materialized a message, just drop the stream
  if (!stream.state.processingMessageId) {
    await discardStream(ctx, streamId)
    await handleStreamEnd(ctx, stream, 'stopped')
    if (
      stream.command.kind === 'invoke' &&
      stream.command.skipThresholdCompaction
    ) {
      await deliverChildReport(ctx, stream, { kind: 'stopped' })
    }
    await scheduleCommandDrain(ctx, stream.sessionId)
    return
  }

  const processingMessageId = stream.state.processingMessageId
  const message = await ctx.db.get(processingMessageId)
  const row = await getProcessingSegmentRow(ctx, stream)
  // Task calls the turn never got to spawn can't report back
  const rawParts = row?.parts ?? []
  const taskSettled = settleAbandonedTaskParts(rawParts) ?? rawParts
  const parts = finalizeMessageParts(
    settleAbortedYieldParts(settleAbortedAskParts(taskSettled)),
  )
  const metadata = preserveStoppedStreamError(
    row?.metadata,
    stream.state.retryError,
  )
  const restored =
    row && message ? await restoreEmptyRetry(ctx, stream, message, row) : false

  let previewParts = parts
  if (!restored && row && message) {
    const segments = await finalizeTurn(ctx, { message, row, parts, metadata })
    previewParts = segments.flatMap((segment) => segment.parts)
  } else if (!restored) {
    await ctx.db.patch(processingMessageId, {
      status: 'done',
      metadata: preserveStoppedStreamError(
        message?.metadata,
        stream.state.retryError,
      ),
    })
  }
  await demoteFailedSummary(ctx, stream)

  await discardStream(ctx, streamId)

  await handleStreamEnd(ctx, stream, 'stopped')

  if (!restored) {
    await reserveSegmentEvaluation(ctx, {
      messageId: processingMessageId,
      invokerId: stream.invokedBy,
      parts,
      version: row?.version ?? 1,
      segmentIndex: row?.segmentIndex ?? 0,
    })
  }

  const shouldSyncActivity =
    stream.command.kind === 'invoke' ||
    (!restored && (await isLatestRetry(ctx, stream, message)))
  if (shouldSyncActivity) {
    await syncActivity(ctx, stream.sessionId, previewParts, {
      keepPreviewIfEmpty: true,
    })
    await scheduleTitle(ctx, stream.sessionId)
  }

  // Foreground sidecar jobs must not outlive the stream that started them
  await killSessionJobs(ctx, stream.sessionId)

  await deliverChildReport(ctx, stream, { kind: 'stopped' })

  await scheduleCommandDrain(ctx, stream.sessionId)
}

export async function demoteFailedSummary(
  ctx: MutationCtx,
  stream: Doc<'streams'>,
) {
  if (stream.command.kind !== 'compact') return
  if (!stream.state.processingMessageId) return
  await ctx.db.patch(stream.state.processingMessageId, {
    type: undefined,
    ...(stream.command.thresholdResume && {
      contextEligible: false,
      summaryBoundaryCreationTime: undefined,
    }),
  })
  const message = await ctx.db.get(stream.state.processingMessageId)
  if (message) await reconcileFinishedLinkPreviews(ctx, message)
}

export function preserveStoppedStreamError(
  metadata: Doc<'messages'>['metadata'],
  retryError: string | undefined,
): Doc<'messages'>['metadata'] {
  if (!retryError) return metadata

  const previous = metadata?.error
  if (!previous || previous === retryError) {
    return { ...metadata, error: retryError }
  }

  return { ...metadata, error: `${previous}\n${retryError}` }
}

/** Reclaims unused output before deleting its owning stream. */
export async function discardStream(ctx: MutationCtx, streamId: Id<'streams'>) {
  await finishChanges(ctx, streamId)
  await cancelForStream(ctx, streamId, 'Owning turn ended.')
  await settleStream(ctx, streamId, 'unavailable')
  await cleanUpOffloadedOutputs(ctx, streamId)
  await cleanUpGeneratedAttachments(ctx, streamId)
  await expireStreamTransfers(ctx, streamId)
  const stream = await ctx.db.get(streamId)
  if (stream) await releaseCells(ctx, stream)
  await cancelStreamEvaluations(ctx, streamId)
  await releaseEvaluation(ctx, stream?.promptEvaluationId)
  await ctx.db.delete(streamId)
}
