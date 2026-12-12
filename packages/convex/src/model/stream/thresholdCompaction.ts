import { usableContextWindow } from '@cv/core/discovered-model'
import { messagePosition } from '@cv/core/message-position'
import { hasPendingQuestions } from '@cv/core/utils/ask'
import { hasPendingToolApprovals } from '@cv/core/utils/tool-parts'
import { hasPendingYield } from '@cv/core/utils/yield'
import { pendingExecScript } from '@cv/core/workspace/exec'

import type { Doc, Id } from '../../_generated/dataModel'
import type { MutationCtx } from '../../_generated/server'
import { error } from '../../errors'
import { hasUnsettledTaskParts } from '../../lib/subagent'
import type { QueuedCommand } from '../../validators/commands'
import type { SessionMode } from '../../validators/sessionModes'
import type { ThresholdCompactionArgs } from '../../validators/streams'
import { effectiveAgentSelection } from '../agent/modelOverride'
import { insertCommandChip, markCommandChip } from '../chat/commandChips'
import { readQueuedCompaction, removeQueuedCompactions } from '../chat/compactionQueue'
import { scheduledCompactForStream } from '../chat/scheduling'
import { pending as pendingMcp } from '../mcp/operations/records'
import { finalizeTurn, getProcessingSegmentRow, insertMessage } from '../messageContents'
import { finalizeMessageParts } from '../messages'
import { releaseEvaluation } from '../promptEvaluation/records'
import { reserveSegmentEvaluation } from '../promptEvaluation/reserve'
import { getSavedModel } from '../provider/providers'
import { cancel as cancelEvent, consume as consumeEvent } from '../scheduledEvents'
import { patchState } from '../session/state'
import { hasPendingShellWait } from '../shell/waits'
import { ownsExecution, scheduleStream } from './execution'
import { canCheckCompactionThreshold, resolveHistoryBoundary } from './historyBoundary'
import { isApprovedToolAwaitingExecution } from './lifecycleProgress'
import { isPendingSleep } from './sleep'
import { honorSoftStop } from './stop'
import type { RunningStream } from './types'

/** Returns true when the action must exit before sending its prepared request. */
export async function _compactAtThreshold(
  ctx: MutationCtx,
  args: ThresholdCompactionArgs,
) {
  const stream = await ctx.db.get(args.streamId)
  if (!ownsExecution(stream, args)) return true
  if (await honorSoftStop(ctx, stream)) return true
  const command = stream.command
  if (command.kind !== 'invoke' || !canCheckCompactionThreshold(command)) {
    return false
  }

  if (!(await matchesPreparedModel(ctx, stream, args))) {
    await scheduleStream(ctx, stream._id)
    return true
  }

  const output = await settledCompactionOutput(ctx, stream)
  const snapshot = output && await compactionSnapshot(ctx, stream, output)
  if (!snapshot) return false

  if (args.environment) {
    await patchState(ctx, stream.sessionId, { environment: args.environment })
  }
  const { queue, entry: manual } = await readQueuedCompaction(ctx, stream.sessionId)
  if (manual) {
    await removeQueuedCompactions(ctx, stream.sessionId, queue, manual)
  }
  await startStepCompaction(ctx, stream, snapshot, command.mode, manual)

  return true
}

async function matchesPreparedModel(
  ctx: MutationCtx,
  stream: RunningStream,
  { modelId, contextWindow }: ThresholdCompactionArgs,
) {
  const [session, agent] = await Promise.all([
    ctx.db.get(stream.sessionId),
    ctx.db.get(stream.agentId),
  ])
  if (!agent || !session) return false
  if (
    effectiveAgentSelection(session, agent.modelOverride).modelId !== modelId
  ) {
    return false
  }

  const saved = await getSavedModel(ctx, agent.ownerId, modelId)
  return (
    saved?.model.available !== false
    && !saved?.model.trimContext
    && usableContextWindow(saved?.model.contextWindow) === contextWindow
  )
}

function hasUnsettledWork(parts: unknown[]) {
  return (
    parts.some(isApprovedToolAwaitingExecution)
    || hasPendingToolApprovals(parts)
    || hasPendingQuestions(parts)
    || hasPendingYield(parts)
    || hasUnsettledTaskParts(parts)
    || parts.some(pendingExecScript)
    || parts.some(isPendingSleep)
  )
}

export async function settledCompactionOutput(
  ctx: MutationCtx,
  stream: RunningStream,
) {
  const [message, row] = await Promise.all([
    ctx.db.get(stream.state.processingMessageId),
    getProcessingSegmentRow(ctx, stream),
  ])
  if (!message || !row || hasUnsettledWork(row.parts)) return null
  if (hasPendingShellWait(row)) return null
  const execution = { streamId: stream._id, generation: stream.generation }
  if ((await pendingMcp(ctx, execution)).length) return null

  const hasOutput = row.parts.length > 0 || row.segmentIndex > 0
  return { message, row, hasOutput }
}

type CompactionOutput = NonNullable<Awaited<ReturnType<typeof settledCompactionOutput>>>

export async function compactionSnapshot(
  ctx: MutationCtx,
  stream: RunningStream,
  output: CompactionOutput,
) {
  const boundary = await findCompactionBoundary(ctx, stream, output)
  return boundary ? { ...output, boundary } : null
}

async function findCompactionBoundary(
  ctx: MutationCtx,
  stream: RunningStream,
  { message, hasOutput }: CompactionOutput,
) {
  const { floor } = await resolveHistoryBoundary(ctx, stream)
  if (hasOutput && message._creationTime > floor) {
    const inputBoundary = stream.contextBoundaryMessageId
    if (
      inputBoundary
      && (stream.contextBoundaryCreationTime ?? 0) > message._creationTime
    ) {
      return (await ctx.db.get(inputBoundary)) ?? message
    }
    return message
  }

  const upper = stream.contextBoundaryCreationTime
  if (upper === undefined || upper <= floor) return null

  return ctx.db
    .query('messages')
    .withIndex('by_sessionId_status_contextEligible', (q) =>
      q
        .eq('sessionId', stream.sessionId)
        .eq('status', 'done')
        .eq('contextEligible', true)
        .gt('_creationTime', floor)
        .lte('_creationTime', upper))
    .filter((q) =>
      q.and(
        q.eq(q.field('role'), 'assistant'),
        q.neq(q.field('type'), 'summary'),
      )
    )
    .order('desc')
    .first()
}

type CompactionSnapshot = NonNullable<Awaited<ReturnType<typeof compactionSnapshot>>>

export async function startStepCompaction(
  ctx: MutationCtx,
  stream: RunningStream,
  snapshot: CompactionSnapshot,
  mode: SessionMode | undefined,
  manual?: QueuedCommand,
) {
  const { boundary } = snapshot
  const output = await prepareSummaryOutput(ctx, snapshot, stream)
  await announceStepCompaction(ctx, stream, output.processingMessageId, manual)

  await ctx.db.patch(stream._id, {
    command: {
      kind: 'compact',
      ...(manual ? { instructions: manual.argument } : { autoCompact: true }),
      preserveContextBoundary: true,
      thresholdResume: { mode, omitActiveMedia: stream.omitActiveMedia },
    },
    state: { phase: 'reserved', ...output },
    contextBoundaryMessageId: boundary._id,
    contextBoundaryCreationTime: boundary._creationTime,
    providerContinuity: undefined,
  })
  await ctx.db.patch(output.processingMessageId, {
    type: 'summary',
    summaryBoundaryCreationTime: boundary._creationTime,
  })
  await scheduleStream(ctx, stream._id, { resetAttempt: true })
}

async function announceStepCompaction(
  ctx: MutationCtx,
  stream: RunningStream,
  summaryMessageId: Id<'messages'>,
  manual?: QueuedCommand,
) {
  const event = await scheduledCompactForStream(ctx, stream)
  if (manual) {
    if (event) await cancelEvent(ctx, event, 'Replaced by /compact')
    if (manual.messageId) await markCommandChip(ctx, manual.messageId, 'ran')
    return
  }
  if (event) {
    await consumeEvent(ctx, event)
    return
  }

  const summary = await ctx.db.get(summaryMessageId)
  if (!summary) error('Compaction summary missing', 500)
  await insertCommandChip(
    ctx,
    stream.sessionId,
    stream.invokedBy,
    { name: 'autoCompact', source: 'contextWindow' },
    'ran',
    summary,
  )
}

async function prepareSummaryOutput(
  ctx: MutationCtx,
  { message, row, hasOutput }: CompactionSnapshot,
  stream: RunningStream,
) {
  const invokedBy = stream.invokedBy
  if (!hasOutput) {
    await detachContextNotes(ctx, message)
    await clearPreparedRecall(ctx, message, row)
    return { processingMessageId: message._id, processingContentId: row._id }
  }

  const parts = finalizeMessageParts(row.parts)
  await finalizeTurn(ctx, {
    message,
    row,
    parts,
    metadata: row.metadata,
  })
  await reserveSegmentEvaluation(ctx, {
    messageId: message._id,
    invokerId: invokedBy,
    parts,
    version: row.version,
    segmentIndex: row.segmentIndex,
  })
  const output = await insertMessage(
    ctx,
    {
      sessionId: message.sessionId,
      sender: message.sender,
      role: 'assistant',
      status: 'processing',
    },
    [],
  )
  return {
    processingMessageId: output.messageId,
    processingContentId: output.contentId,
  }
}

/** Discards recall prepared for a reply that was repurposed as a summary. */
async function clearPreparedRecall(
  ctx: MutationCtx,
  message: Doc<'messages'>,
  row: Doc<'messageContents'>,
) {
  for (const { _id, metadata } of [message, row]) {
    if (!metadata?.recalledMemories) continue
    await ctx.db.patch(_id, {
      metadata: {
        ...metadata,
        recalledMemories: undefined,
        replayRecalledMemories: undefined,
      },
    })
  }
}

/** Keeps notes prepared for the reply outside the summary's frozen input. */
async function detachContextNotes(ctx: MutationCtx, message: Doc<'messages'>) {
  const notes = await ctx.db
    .query('messages')
    .withIndex('by_sessionId_contextAnchor', (q) =>
      q
        .eq('sessionId', message.sessionId)
        .eq('extra.anchorMessageId', message._id))
    .collect()
  for (const note of notes) {
    if (note.extra && 'anchorMessageId' in note.extra) {
      await ctx.db.patch(note._id, {
        position: messagePosition(note),
        extra: {
          ...note.extra,
          anchorMessageId: undefined,
          anchorPartCount: undefined,
          ...('anchorVersion' in note.extra && { anchorVersion: undefined }),
        },
      })
    }
  }
}

/** Re-enters the same invocation after the summary has been committed. */
export async function resumeAfterStepCompaction(
  ctx: MutationCtx,
  stream: Doc<'streams'>,
) {
  if (stream.command.kind !== 'compact' || !stream.command.thresholdResume) {
    return
  }
  await releaseEvaluation(ctx, stream.promptEvaluationId)
  await ctx.db.patch(stream._id, {
    promptEvaluationId: undefined,
    command: {
      kind: 'invoke',
      mode: stream.command.thresholdResume.mode,
      skipThresholdCompaction: true,
    },
    state: { phase: 'reserved' },
    omitActiveMedia: stream.command.thresholdResume.omitActiveMedia,
    providerContinuity: undefined,
    skillCatalogSource: undefined,
    skillAvailability: undefined,
    skillContextPrepared: undefined,
    skillToolkitFingerprint: undefined,
    skillContextMessageId: undefined,
    workspaceContextPrepared: undefined,
    workspaceContextMessageId: undefined,
    mcpContextFingerprint: undefined,
    mcpContextMessageId: undefined,
  })
  await scheduleStream(ctx, stream._id, { resetAttempt: true })
}
