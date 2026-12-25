import { MESSAGE_SPLIT_BUDGET_BYTES } from '@cv/core/const'
import { hasPendingQuestions } from '@cv/core/utils/ask'
import { serializedSize } from '@cv/core/utils/size'
import { hasPendingYield } from '@cv/core/utils/yield'
import { pendingExecScript } from '@cv/core/workspace/exec'
import { mergeScriptDecisions, publishReview, publishScriptQuestions } from '../workspaceExec/approval'

import type { Doc, Id } from '../../_generated/dataModel'
import type { MutationCtx } from '../../_generated/server'
import type { AppendStreamDeltaArgs, PatchStreamMessageArgs, RecordStreamStepArgs, StreamExecutionArgs } from '../../validators/streams'
import { mergePublishedAttachments } from '../attachments/transfers'
import { latestAttachmentSend } from '../chat/attachmentSendRecords'
import { injectDueReminders } from '../chat/reminders'
import { mergeOperationParts } from '../mcp/operations/parts'
import { appendSegment, finalizeTurn, getProcessingSegmentRow, getRawProcessingSegmentRow, insertMessage, patchSegmentParts, sealSegment } from '../messageContents'
import { allowsShellReportFollowUp, notAContextNote, notATranscriptMarker } from '../messages'
import { reserveSegmentEvaluation } from '../promptEvaluation/reserve'
import { advanceStepCount } from '../session/state'
import { newShellReadResults, recordToolDeliveries } from '../shell/outputDeliveries'
import { hasPendingShellWait } from '../shell/waits'
import { interruptRun } from '../tasks/outcomes'
import { type AppendStreamDeltaResult, applyStreamDeltas, canApplyStreamDeltas, listStreamDeltas, STREAM_DELTA_COMPACT_THRESHOLD } from './deltas'
import { ownsExecution } from './execution'
import { isHistoricalTurn } from './historyBoundary'
import { renewStreamLease, STREAM_LEASE_MS } from './lease'
import { startQueuedStepCompaction } from './manualCompaction'
import { isPendingSleep, reserveDirectSleeps } from './sleep'

export async function _patchMessage(
  ctx: MutationCtx,
  { streamId, generation, parts }: PatchStreamMessageArgs,
) {
  const stream = await ctx.db.get(streamId)
  if (!ownsExecution(stream, { streamId, generation })) return false

  const row = await getProcessingSegmentRow(ctx, stream)
  if (!row) return false

  const operations = await mergeOperationParts(ctx, row._id, parts)
  const merged = reserveDirectSleeps(row.parts,
    mergeScriptDecisions(row.parts, mergePublishedAttachments(row.parts, operations)))
  const reads = newShellReadResults(row.parts, merged)
  await patchSegmentParts(ctx, stream.state.processingMessageId, row, merged)
  await publishReview(ctx, stream, row, merged)
  await publishScriptQuestions(ctx, stream, row, merged)
  await recordToolDeliveries(ctx, stream, row, reads)
  await renewStreamLease(ctx, stream)

  return true
}

/** Appends a text/reasoning delta row, compacting periodically into messageContents. */
export async function _appendDelta(
  ctx: MutationCtx,
  { streamId, generation, baseLength, ops }: AppendStreamDeltaArgs,
): Promise<AppendStreamDeltaResult> {
  const stream = await ctx.db.get(streamId)
  if (!ownsExecution(stream, { streamId, generation })) return 'rejected'

  const row = await getRawProcessingSegmentRow(ctx, stream)
  if (!row) return 'rejected'
  if (ops.length === 0) {
    await renewStreamLease(ctx, stream)
    return 'applied'
  }

  const existing = await listStreamDeltas(ctx, row._id)
  if (!canApplyStreamDeltas(row.parts, existing, baseLength, ops)) {
    return 'resync'
  }

  if (existing.length + 1 >= STREAM_DELTA_COMPACT_THRESHOLD) {
    const compacted = applyStreamDeltas(row.parts, [...existing, { ops }])
    await Promise.all([
      ctx.db.patch(row._id, { parts: compacted, transcriptSizeBytes: undefined }),
      ...existing.map((delta) => ctx.db.delete(delta._id)),
    ])
  } else {
    const seq = existing.length > 0 ? existing[existing.length - 1].seq + 1 : 1
    await ctx.db.insert('streamDeltas', {
      contentId: row._id,
      streamId,
      seq,
      ops,
    })
  }

  const firstPushToEmptySegment = row.segmentIndex === 0
    && row.parts.length === 0
    && existing.length === 0
    && ops.some((op) => op.kind === 'push_part')
  if (firstPushToEmptySegment) {
    const message = await ctx.db.get(stream.state.processingMessageId)
    if (message && !message.contextEligible) {
      await ctx.db.patch(message._id, { contextEligible: true })
    }
  }

  await renewStreamLease(ctx, stream)
  return 'applied'
}

/**
 * Seals the in-flight turn and starts a fresh one when a message arrived after
 * it, moving the context boundary onto the newest message.
 *
 * @returns true when the turn was rolled over.
 */
export async function consumeInterjections(
  ctx: MutationCtx,
  stream: Doc<'streams'>,
) {
  const command = stream.command
  if (command.kind === 'compact' || isHistoricalTurn(command)) return false
  if (!stream.state.processingMessageId) return false

  const current = await ctx.db.get(stream.state.processingMessageId)
  if (!current) return false

  const row = await getProcessingSegmentRow(ctx, stream)

  // An approved call must execute in the turn that issued it. Rolling over
  // here would finalize it as unanswered before the resumed SDK stream gets a
  // chance to run the tool.
  if (
    row
    && (row.parts.some(pendingExecScript) || hasPendingYield(row.parts)
      || hasPendingQuestions(row.parts) || row.parts.some(isPendingSleep))
  ) return false
  if (hasPendingShellWait(row)) return false
  if (row?.parts.some(isApprovedToolAwaitingExecution)) return false
  const pendingMcp = await ctx.db
    .query('mcpOperations')
    .withIndex('by_streamId_delivered',
      (q) => q.eq('streamId', stream._id).eq('delivered', false))
    .first()
  if (pendingMcp) return false

  const newer = await ctx.db
    .query('messages')
    .withIndex('by_sessionId', (q) =>
      q
        .eq('sessionId', stream.sessionId)
        .gt('_creationTime', current._creationTime))
    .filter(notATranscriptMarker)
    .filter(notAContextNote)
    .filter(allowsShellReportFollowUp)
    .order('desc')
    .first()

  if (!newer) return false
  if (await latestAttachmentSend(ctx, stream.sessionId)) return false
  if (stream.taskRunId && newer.sender.type === 'user') {
    await interruptRun(ctx, stream)
  }

  if (row) {
    await finalizeTurn(ctx, {
      message: current,
      row,
      parts: row.parts,
      metadata: row.metadata,
    })
    await reserveSegmentEvaluation(ctx, {
      messageId: current._id,
      invokerId: stream.invokedBy,
      parts: row.parts,
      version: row.version,
      segmentIndex: row.segmentIndex,
    })
  } else {
    await ctx.db.patch(current._id, { status: 'done' })
  }
  await rolloverProcessingMessage(ctx, stream, current, newer)
  return true
}

export function isApprovedToolAwaitingExecution(part: unknown) {
  const typed = part as { type?: unknown; state?: unknown }
  return (
    typeof typed?.type === 'string'
    && typed.type.startsWith('tool-')
    && typed.state === 'approval-responded'
  )
}

export async function _continue(
  ctx: MutationCtx,
  { streamId, generation }: StreamExecutionArgs,
) {
  const stream = await ctx.db.get(streamId)
  if (!ownsExecution(stream, { streamId, generation })) return false

  const current = await ctx.db.get(stream.state.processingMessageId)
  if (!current) return false

  const row = await getProcessingSegmentRow(ctx, stream)

  if (
    row
    && (row.parts.some(pendingExecScript) || hasPendingYield(row.parts)
      || hasPendingQuestions(row.parts) || row.parts.some(isPendingSleep))
  ) return true
  if (await startQueuedStepCompaction(ctx, stream)) return false
  if (await consumeInterjections(ctx, stream)) return true

  // Split a large turn: seal the active segment and stream into a fresh
  // one. The doc stays processing, the context boundary doesn't move.
  const size = row && stream.command.kind !== 'compact'
    ? serializedSize(row.parts) + serializedSize(row.memorySnapshots)
    : 0

  if (row && size > MESSAGE_SPLIT_BUDGET_BYTES) {
    await sealSegment(ctx, row, row.parts, row.metadata)
    await reserveSegmentEvaluation(ctx, {
      messageId: current._id,
      invokerId: stream.invokedBy,
      parts: row.parts,
      version: row.version,
      segmentIndex: row.segmentIndex,
    })
    const contentId = await appendSegment(ctx, row)
    await ctx.db.patch(streamId, {
      state: { ...stream.state, processingContentId: contentId },
      attempt: 0,
      leaseExpiresAt: Date.now() + STREAM_LEASE_MS,
    })
  } else {
    await ctx.db.patch(streamId, {
      attempt: 0,
      leaseExpiresAt: Date.now() + STREAM_LEASE_MS,
    })
  }

  return true
}

/** Records a completed invoke step and injects notes at a safe continuation. */
export async function _recordStep(
  ctx: MutationCtx,
  { streamId, generation, interruptible }: RecordStreamStepArgs,
) {
  const stream = await ctx.db.get(streamId)
  if (!ownsExecution(stream, { streamId, generation })) return false
  if (stream.command.kind !== 'invoke') return false

  const row = await getProcessingSegmentRow(ctx, stream)
  if (row?.parts.some(pendingExecScript)) return false
  const stepCount = await advanceStepCount(ctx, stream.sessionId)
  if (!interruptible) return true

  const session = await ctx.db.get(stream.sessionId)
  if (!session) return false

  // _continue consumes interval reminders after this mutation, never mid tool call.
  await injectDueReminders(ctx, session, stream.invokedBy, stepCount)
  return true
}

/** Inserts a fresh output message and repoints the stream at it. */
export async function rolloverProcessingMessage(
  ctx: MutationCtx,
  stream: Doc<'streams'>,
  current: Doc<'messages'>,
  boundary: { _id: Id<'messages'>; _creationTime: number },
) {
  const { messageId, contentId } = await insertMessage(
    ctx,
    {
      sessionId: stream.sessionId,
      sender: current.sender,
      role: 'assistant',
      status: 'processing',
    },
    [],
  )

  await ctx.db.patch(stream._id, {
    state: {
      ...stream.state,
      processingMessageId: messageId,
      processingContentId: contentId,
    },
    contextBoundaryMessageId: boundary._id,
    contextBoundaryCreationTime: boundary._creationTime,
    attempt: 0,
    leaseExpiresAt: Date.now() + STREAM_LEASE_MS,
  })
}
