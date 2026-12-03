import * as ToolNames from '@cv/core/tool-names'

import { internal } from '../../_generated/api'
import type { Doc } from '../../_generated/dataModel'
import type { MutationCtx } from '../../_generated/server'
import type { StreamExecutionArgs } from '../../validators/streams'
import { patchSegmentParts } from '../messageContents'
import { sleepInput } from '../tool/sleep'
import { matchesExecution, scheduleStream } from './execution'
import { STREAM_LEASE_MS } from './lease'
import type { RunningStream } from './types'

type SleepPart = {
  type: typeof ToolNames.SLEEP_TOOL_PART_TYPE
  state: 'input-available'
  toolCallId: string
  input: unknown
  programId?: string
  sleepUntil?: number
}

export function isPendingSleep(part: unknown): part is SleepPart {
  const tool = part as Partial<SleepPart> | null
  return tool?.type === ToolNames.SLEEP_TOOL_PART_TYPE && tool.state === 'input-available'
}

export function startSleep(input: unknown, now = Date.now()) {
  const parsed = sleepInput.safeParse(input)
  return parsed.success ? now + parsed.data.seconds * 1000 : undefined
}

/** Repeated SDK patches must keep the original deadline for each direct call. */
export function reserveDirectSleeps(saved: unknown[], incoming: unknown[]) {
  const directSleeps = incoming.some(part =>
    isPendingSleep(part) && !part.programId
  )
  if (!directSleeps) return incoming
  const deadlines = new Map(
    saved.filter(isPendingSleep).map(
      part => [part.toolCallId, part.sleepUntil],
    ),
  )
  return incoming.map(part => {
    if (!isPendingSleep(part) || part.programId) return part
    const sleepUntil = deadlines.get(part.toolCallId) ?? startSleep(part.input)
    if (sleepUntil === undefined) {
      return {
        ...part,
        state: 'output-error',
        errorText: 'Invalid sleep duration',
      }
    }
    return { ...part, sleepUntil }
  })
}

export async function finishDirectSleeps(
  ctx: MutationCtx,
  stream: RunningStream,
  row: Doc<'messageContents'>,
  parts: unknown[],
  now = Date.now(),
) {
  let changed = false
  const next = parts.map(part => {
    if (!isPendingSleep(part) || part.programId) return part
    const wakeAt = part.sleepUntil
    if (wakeAt === undefined || wakeAt > now) return part
    changed = true
    return { ...part, state: 'output-available', output: { wakeAt } }
  })
  if (!changed) return parts
  await patchSegmentParts(ctx, stream.state.processingMessageId, row, next)
  return next
}

export function nextSleepDeadline(parts: unknown[]) {
  return parts.filter(isPendingSleep).reduce<number | undefined>(
    (next, part) => {
      const at = part.sleepUntil
      return next === undefined || (at !== undefined && at < next) ? at : next
    },
    undefined,
  )
}

/** One replaceable wake-up per parked turn, shared by direct and nested waits. */
export async function scheduleSleepWake(
  ctx: MutationCtx,
  stream: RunningStream,
  at: number | undefined,
) {
  if (at === undefined) return
  const jobId = await ctx.scheduler.runAt(Math.max(at, Date.now()),
    internal.streams._wakeSleep, {
    streamId: stream._id,
    generation: stream.generation,
  })
  await ctx.db.patch(stream._id, { sleepWake: { at, jobId } })
}

export async function parkSleep(
  ctx: MutationCtx,
  stream: RunningStream,
  at: number,
) {
  await scheduleSleepWake(ctx, stream, at)
  await ctx.db.patch(stream._id, {
    state: { ...stream.state, phase: 'awaiting_sleep' },
    leaseExpiresAt: Math.max(at, Date.now()) + STREAM_LEASE_MS,
  })
}

/** Atomically claims the wake-up and starts a fresh action for the same turn. */
export async function wakeSleep(ctx: MutationCtx, args: StreamExecutionArgs) {
  const stream = await ctx.db.get(args.streamId)
  if (!matchesExecution(stream, args) || !stream.sleepWake) return
  if (stream.sleepWake.at > Date.now() || stream.state.phase === 'stopping') {
    return
  }
  await ctx.db.patch(stream._id, { sleepWake: undefined })
  await scheduleStream(ctx, stream._id)
}
