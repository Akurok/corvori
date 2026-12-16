import { orderContextNotes } from '@cv/core/context-notes'

import type { Doc, Id } from '../../_generated/dataModel'
import type { QueryCtx } from '../../_generated/server'
import type { ProviderHistorySnapshotArgs, StreamExecutionArgs } from '../../validators/streams'
import type { MessageWithParts } from '../messageContents'
import { withModelParts } from '../promptEvaluation/messageParts'
import { evaluateHistoryStatus, historyEvaluationStatus, readHistoryEvaluationInputs } from '../promptEvaluation/state'
import { getState } from '../session/state'
import { contextNoteMatchesVersion } from './contextNotes'
import { ownsExecution } from './execution'
import { replaysProcessingMessage, resolveHistoryBoundary } from './historyBoundary'

type Boundary = Awaited<ReturnType<typeof resolveHistoryBoundary>>

export async function _getProviderHistory(
  ctx: QueryCtx,
  execution: StreamExecutionArgs,
) {
  const stream = await ctx.db.get(execution.streamId)
  if (!ownsExecution(stream, execution)) return []
  const boundary = await resolveHistoryBoundary(ctx, stream)
  if (await hasUnsettledEvaluation(ctx, stream, boundary)) return []
  const [completed, live] = await Promise.all([
    readCompleted(ctx, stream, boundary),
    readLive(ctx, stream, boundary.floor),
  ])
  return assembleProviderHistory(completed, live)
}

export async function _getProviderHistorySnapshot(
  ctx: QueryCtx,
  { knownHistory, ...execution }: ProviderHistorySnapshotArgs,
) {
  const stream = await ctx.db.get(execution.streamId)
  if (!ownsExecution(stream, execution)) return null

  const [boundary, state, session, evalInputs] = await Promise.all([
    resolveHistoryBoundary(ctx, stream),
    getState(ctx, stream.sessionId),
    ctx.db.get(stream.sessionId),
    readHistoryEvaluationInputs(ctx, stream),
  ])
  const evalStatus = await evaluateHistoryStatus(
    ctx,
    stream,
    boundary,
    evalInputs,
  )
  if (
    evalStatus.waiting
    || evalStatus.needsLiveEvaluation
    || Boolean(evalStatus.error)
  ) {
    return { waiting: true as const }
  }
  const identity = JSON.stringify([
    stream._id,
    stream.generation,
    stream.sessionId,
    stream.agentId,
    stream.state.processingMessageId,
    boundary.floor,
    boundary.upper,
    boundary.summary?._id,
    state?.completedHistoryRevision ?? 0,
  ])
  const [completed, live] = await Promise.all([
    knownHistory === identity ? null : readCompleted(ctx, stream, boundary),
    readLive(ctx, stream, boundary.floor),
  ])

  return {
    identity,
    completed,
    live,
    sessionMode: session?.mode === 'plan' ? ('plan' as const) : undefined,
  }
}

async function hasUnsettledEvaluation(
  ctx: QueryCtx,
  stream: Doc<'streams'>,
  boundary: Boundary,
) {
  const status = await historyEvaluationStatus(ctx, stream, boundary)
  return status.waiting || status.needsLiveEvaluation || Boolean(status.error)
}

async function readCompleted(
  ctx: QueryCtx,
  stream: Doc<'streams'>,
  { floor, upper, summary }: Boundary,
) {
  const messages = await listDoneHistory(ctx, stream.sessionId, floor, upper)
  const ordered = summary
    ? [summary, ...messages.filter((message) => message._id !== summary._id)]
    : messages
  return joinVisibleHistory(ctx, stream, ordered)
}

async function readLive(ctx: QueryCtx, stream: Doc<'streams'>, floor: number) {
  const currentId = stream.state.processingMessageId
  if (!currentId) return { notes: [], current: null }
  const includeCurrent = replaysProcessingMessage(stream.command)
  const [notes, current] = await Promise.all([
    ctx.db
      .query('messages')
      .withIndex('by_sessionId_contextAnchor', (q) =>
        q
          .eq('sessionId', stream.sessionId)
          .eq('extra.anchorMessageId', currentId))
      .collect(),
    includeCurrent ? ctx.db.get(currentId) : null,
  ])

  const visible = notes.filter(note => note.contextEligible && note._creationTime > floor)
  const [joinedNotes, joinedCurrent] = await Promise.all([
    joinVisibleHistory(ctx, stream, visible),
    current ? withModelParts(ctx, current) : null,
  ])

  return { notes: joinedNotes, current: joinedCurrent }
}

async function joinVisibleHistory(
  ctx: QueryCtx,
  stream: Doc<'streams'>,
  rows: Doc<'messages'>[],
) {
  const visible = await Promise.all(rows.map(async row => {
    if (row.type === 'mcp' && row.sender.id !== stream.agentId) return null
    if (!(await contextNoteMatchesVersion(ctx, row))) return null
    return withModelParts(ctx, row)
  }))
  return visible.filter(row => row !== null)
}

export function assembleProviderHistory(
  completed: MessageWithParts[],
  live: Awaited<ReturnType<typeof readLive>>,
) {
  const completedIds = new Set(completed.map(({ _id }) => _id))
  return orderContextNotes([
    ...completed,
    ...live.notes.filter((row) => !completedIds.has(row._id)),
    ...(live.current?.parts.length ? [live.current] : []),
  ])
}

export function listDoneHistory(
  ctx: QueryCtx,
  sessionId: Id<'sessions'>,
  floor: number,
  upper: number,
) {
  if (floor >= upper) return []
  return ctx.db
    .query('messages')
    .withIndex('by_sessionId_status_contextEligible', (q) =>
      q
        .eq('sessionId', sessionId)
        .eq('status', 'done')
        .eq('contextEligible', true)
        .gt('_creationTime', floor)
        .lte('_creationTime', upper))
    .order('asc')
    .collect()
}
