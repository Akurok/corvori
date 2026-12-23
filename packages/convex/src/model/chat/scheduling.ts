import { parseDurationMs } from '@cv/core/utils/duration'

import type { Doc, Id } from '../../_generated/dataModel'
import type { MutationCtx } from '../../_generated/server'
import { error, sanitizeChatError } from '../../errors'
import type { AuthMutationCtx } from '../../functions'
import * as Events from '../scheduledEvents'
import * as Memberships from '../session/memberships'
import { requestImmediateStop } from '../stream/stop'
import { insertCommandChip } from './commandChips'
import { clearQueuedCompactions, followUpAfterCompaction, readQueuedCompaction, startQueuedCompaction } from './compactionQueue'
import { executeCompact } from './send'

export async function timeout(
  ctx: AuthMutationCtx,
  { sessionId, duration }: { sessionId: Id<'sessions'>; duration: string },
) {
  const { session } = await Memberships.requireMember(
    ctx,
    sessionId,
    ctx.userId,
  )
  Memberships.requireEnabled(session)

  const stream = await Memberships.getActiveStream(ctx, sessionId)
  if (!stream) error('No active agent turn', 409)

  let delayMs: number
  try {
    delayMs = parseDurationMs(duration)
  } catch {
    error('Use a non negative duration in seconds, or with s, m, or h', 400)
  }

  const at = Date.now() + delayMs
  if (!Number.isFinite(at) || Number.isNaN(new Date(at).getTime())) {
    error('Invalid number', 400)
  }

  const messageId = await insertCommandChip(
    ctx,
    sessionId,
    ctx.userId,
    { name: 'timeout', argument: duration.trim() },
    'queued',
  )

  await Events.replace(ctx, {
    sessionId,
    invokedBy: ctx.userId,
    dedupeKey: 'timeout',
    trigger: { type: 'at', at },
    action: { type: 'soft_stop_stream' },
    targetStreamId: stream._id,
    messageId,
  })
}

export async function autoCompact(
  ctx: AuthMutationCtx,
  { sessionId }: { sessionId: Id<'sessions'> },
) {
  const { session } = await Memberships.requireMember(
    ctx,
    sessionId,
    ctx.userId,
  )
  Memberships.requireEnabled(session)
  if (!session.activeAgentId) error('No active agent', 409)

  const stream = await Memberships.getActiveStream(ctx, sessionId)
  const targetStreamId =
    stream?.command.kind === 'invoke' ? stream._id : undefined
  const messageId = await insertCommandChip(
    ctx,
    sessionId,
    ctx.userId,
    { name: 'autoCompact' },
    'queued',
  )

  await Events.replace(ctx, {
    sessionId,
    invokedBy: ctx.userId,
    dedupeKey: 'autoCompact',
    trigger: { type: 'stream_end' },
    action: { type: 'compact_session' },
    targetStreamId,
    messageId,
  })
}

/** Runs an event. The scheduled function itself must not be cancelled. */
export async function runScheduledEvent(
  ctx: MutationCtx,
  { eventId }: { eventId: Id<'scheduledEvents'> },
) {
  const event = await Events.getById(ctx, eventId)
  if (!event || event.trigger.type !== 'at') return

  const chip = await ctx.db.get(event.messageId)
  if (!chip) {
    await Events.cancel(ctx, event, 'Command deleted', {
      markChip: false,
      cancelJob: false,
    })
    return
  }

  const stream = event.targetStreamId
    ? await ctx.db.get(event.targetStreamId)
    : null

  const targetFinished =
    !stream ||
    stream.sessionId !== event.sessionId ||
    stream.state.phase === 'stopping'
  if (targetFinished) {
    await Events.cancel(ctx, event, 'Turn finished before timeout', {
      cancelJob: false,
    })
    return
  }

  const timedStream = { ...stream, stopAt: Date.now() }
  await ctx.db.patch(stream._id, { stopAt: timedStream.stopAt })

  if (stream.state.phase === 'streaming') {
    await Events.consume(ctx, event, { cancelJob: false })
    return
  }

  const result = await requestImmediateStop(ctx, timedStream)
  await Events.consume(ctx, event, { cancelJob: false })
  if (result === 'deleted') {
    await handleStreamEnd(ctx, timedStream, 'stopped')
  }
}

export type StreamEndOutcome = 'complete' | 'failed' | 'stopped'

export async function scheduledCompactForStream(
  ctx: MutationCtx,
  stream: Doc<'streams'>,
) {
  const event = await Events.getByKey(ctx, stream.sessionId, 'autoCompact')
  if (!event || event.action.type !== 'compact_session') return null
  if (event.targetStreamId && event.targetStreamId !== stream._id) {
    // A missing target rearms the one-shot for the current invoke.
    if (await ctx.db.get(event.targetStreamId)) return null
  }
  return event
}

/** Dispatches and cleans up events attached to a stream's end boundary. */
export async function handleStreamEnd(
  ctx: MutationCtx,
  stream: Doc<'streams'>,
  outcome: StreamEndOutcome,
  handOff = false,
): Promise<boolean> {
  const targeted = await Events.listByTarget(ctx, stream._id)
  for (const event of targeted) {
    if (event.action.type === 'soft_stop_stream') {
      await Events.cancel(ctx, event, 'Turn finished before timeout')
    }
  }

  if (stream.command.kind === 'compact') {
    await clearQueuedCompactions(ctx, stream.sessionId)
    return false
  }

  // Let the successor claim the handoff, then compact before its provider call.
  if (handOff && (await readQueuedCompaction(ctx, stream.sessionId)).entry) {
    return false
  }

  const session = await ctx.db.get(stream.sessionId)
  const followUp = outcome === 'complete' && stream.command.kind === 'invoke'
    && !stream.suppressFollowUp
  const startedManual = session
    ? await startQueuedCompaction(ctx, session, followUp ? stream : undefined)
    : false
  if (stream.command.kind !== 'invoke') return startedManual

  const event = await scheduledCompactForStream(ctx, stream)
  if (event && startedManual) {
    await Events.cancel(ctx, event, 'Replaced by /compact')
  }
  if (startedManual) return true
  if (!event) return false
  return runScheduledCompaction(ctx, { event, stream, session, outcome })
}

type ScheduledCompaction = {
  event: NonNullable<Awaited<ReturnType<typeof scheduledCompactForStream>>>
  stream: Doc<'streams'>
  session: Doc<'sessions'> | null
  outcome: StreamEndOutcome
}

async function runScheduledCompaction(
  ctx: MutationCtx,
  { event, stream, session, outcome }: ScheduledCompaction,
) {
  if (outcome === 'stopped' && !stream.stopAt) {
    await Events.cancel(ctx, event, 'Turn was stopped')
    return false
  }

  if (!session) {
    await Events.cancel(ctx, event, 'Session no longer exists')
    return false
  }

  try {
    const delegatedInput = outcome === 'complete' && stream.reportToParent
      ? await followUpAfterCompaction(ctx, stream)
      : undefined
    const compactStreamId = await executeCompact(
      ctx,
      session,
      event.invokedBy,
      undefined,
      {
        boundaryId: stream.state.processingMessageId,
        preserveContextBoundary: Boolean(stream.state.processingMessageId),
        followUpAfterCompact: outcome === 'complete'
          && !stream.suppressFollowUp,
        autoCompact: true,
        ...delegatedInput,
      },
    )
    if (!compactStreamId) error('Session is busy', 409)
    await Events.consume(ctx, event)
    return true
  } catch (cause) {
    await Events.fail(ctx, event, sanitizeChatError(cause))
    // A delegated turn still needs to answer late input if compaction failed.
    return !stream.reportToParent
  }
}
