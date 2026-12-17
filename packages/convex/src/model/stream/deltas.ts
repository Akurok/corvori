import type { Doc, Id } from '../../_generated/dataModel'
import type { MutationCtx, QueryCtx } from '../../_generated/server'
import type { StreamDeltaOp } from '../../validators/streams'

/** Compact pending deltas into messageContents after this many appends (~6.4s at 200ms). */
export const STREAM_DELTA_COMPACT_THRESHOLD = 32

export type AppendStreamDeltaResult = 'applied' | 'resync' | 'rejected'

type DeltaPartState = 'streaming' | 'done'
type DeltaTextPart = { type: 'text'; text: string; state?: DeltaPartState }
type DeltaReasoningPart = {
  type: 'reasoning'
  id?: string
  text: string
  state?: DeltaPartState
  duration?: number
}

const TEXT_KEYS = new Set(['type', 'text', 'state'])
const REASONING_KEYS = new Set(['type', 'id', 'text', 'state', 'duration'])
const STEP_START_KEYS = new Set(['type'])

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function hasOnlyKeys(record: Record<string, unknown>, allowed: Set<string>) {
  for (const key of Object.keys(record)) {
    if (record[key] !== undefined && !allowed.has(key)) return false
  }
  return true
}

function isValidState(value: unknown): value is DeltaPartState | undefined {
  return value === undefined || value === 'streaming' || value === 'done'
}

function isDeltaTextPart(value: unknown): value is DeltaTextPart {
  return (
    isRecord(value)
    && value.type === 'text'
    && typeof value.text === 'string'
    && isValidState(value.state)
    && hasOnlyKeys(value, TEXT_KEYS)
  )
}

function isDeltaReasoningPart(value: unknown): value is DeltaReasoningPart {
  return (
    isRecord(value)
    && value.type === 'reasoning'
    && (value.id === undefined || typeof value.id === 'string')
    && typeof value.text === 'string'
    && isValidState(value.state)
    && (value.duration === undefined || typeof value.duration === 'number')
    && hasOnlyKeys(value, REASONING_KEYS)
  )
}

function isStepStartPart(value: unknown): value is { type: 'step-start' } {
  return (
    isRecord(value)
    && value.type === 'step-start'
    && hasOnlyKeys(value, STEP_START_KEYS)
  )
}

function isStreamablePushPart(value: unknown): boolean {
  return (
    isStepStartPart(value)
    || isDeltaTextPart(value)
    || isDeltaReasoningPart(value)
  )
}

/** Captures immutable shallow snapshots of text/reasoning parts against in-place SDK updates. */
export function snapshotSyncedParts(parts: ReadonlyArray<unknown>): unknown[] {
  return parts.map((part) =>
    isDeltaTextPart(part) || isDeltaReasoningPart(part) ? { ...part } : part
  )
}

/**
 * Computes append-only delta ops from `prev` to `next`, or `null` when a full
 * segment patch is required (structural edits, tool calls, or extra metadata).
 */
export function computeStreamDelta(
  prev: ReadonlyArray<unknown>,
  next: ReadonlyArray<unknown>,
): StreamDeltaOp[] | null {
  if (next.length < prev.length) return null

  const ops: StreamDeltaOp[] = []
  for (let index = 0; index < prev.length; index++) {
    const diff = diffExistingPart(prev[index], next[index], index)
    if (diff === 'fallback') return null
    if (diff) ops.push(diff)
  }

  for (let index = prev.length; index < next.length; index++) {
    const part = next[index]
    if (!isStreamablePushPart(part)) return null
    ops.push({ kind: 'push_part', part })
  }

  return ops
}

function diffExistingPart(
  prev: unknown,
  next: unknown,
  partIndex: number,
): StreamDeltaOp | null | 'fallback' {
  if (Object.is(prev, next)) return null
  if (isStepStartPart(prev) && isStepStartPart(next)) return null

  if (isDeltaTextPart(prev) && isDeltaTextPart(next)) {
    return diffTextPart(prev, next, partIndex)
  }
  if (isDeltaReasoningPart(prev) && isDeltaReasoningPart(next)) {
    return diffReasoningPart(prev, next, partIndex)
  }
  return 'fallback'
}

function diffTextPart(
  prev: DeltaTextPart,
  next: DeltaTextPart,
  partIndex: number,
): StreamDeltaOp | null | 'fallback' {
  if (!next.text.startsWith(prev.text)) return 'fallback'
  const delta = next.text.slice(prev.text.length)
  const stateChanged = prev.state !== next.state
  if (!delta && !stateChanged) return null
  if (stateChanged && !next.state) return 'fallback'

  return {
    kind: 'append_text',
    partIndex,
    delta,
    ...(stateChanged ? { state: next.state } : {}),
  }
}

function diffReasoningPart(
  prev: DeltaReasoningPart,
  next: DeltaReasoningPart,
  partIndex: number,
): StreamDeltaOp | null | 'fallback' {
  if (prev.id !== next.id || !next.text.startsWith(prev.text)) return 'fallback'
  const delta = next.text.slice(prev.text.length)
  const stateChanged = prev.state !== next.state
  const durationChanged = prev.duration !== next.duration
  if (!delta && !stateChanged && !durationChanged) return null
  if (stateChanged && !next.state) return 'fallback'
  if (durationChanged && typeof next.duration !== 'number') return 'fallback'

  return {
    kind: 'append_reasoning',
    partIndex,
    delta,
    ...(stateChanged ? { state: next.state } : {}),
    ...(durationChanged ? { duration: next.duration } : {}),
  }
}

/** Verifies that `ops` align with the current segment plus pending deltas. */
export function canApplyStreamDeltas(
  baseParts: ReadonlyArray<unknown>,
  existing: ReadonlyArray<Pick<Doc<'streamDeltas'>, 'ops'>>,
  baseLength: number,
  ops: ReadonlyArray<StreamDeltaOp>,
): boolean {
  const kinds = baseParts.map(deltaTargetKind)
  for (const delta of existing) {
    for (const op of delta.ops) {
      if (op.kind === 'push_part') kinds.push(deltaTargetKind(op.part))
    }
  }
  if (kinds.length !== baseLength) return false

  for (const op of ops) {
    if (op.kind === 'push_part') {
      if (!isStreamablePushPart(op.part)) return false
      kinds.push(deltaTargetKind(op.part))
    } else if (op.kind === 'append_text') {
      if (kinds[op.partIndex] !== 'text') return false
    } else if (kinds[op.partIndex] !== 'reasoning') {
      return false
    }
  }
  return true
}

function deltaTargetKind(part: unknown): 'text' | 'reasoning' | null {
  if (isDeltaTextPart(part)) return 'text'
  if (isDeltaReasoningPart(part)) return 'reasoning'
  return null
}

/** Folds ordered append-only deltas onto a segment's base parts array. */
export function applyStreamDeltas(
  baseParts: ReadonlyArray<unknown>,
  deltas: ReadonlyArray<Pick<Doc<'streamDeltas'>, 'ops'>>,
): unknown[] {
  if (deltas.length === 0) return baseParts as unknown[]
  const parts = baseParts.slice()
  for (const { ops } of deltas) {
    for (const op of ops) {
      applyOp(parts, op)
    }
  }
  return parts
}

function applyOp(parts: unknown[], op: StreamDeltaOp) {
  if (op.kind === 'push_part') {
    parts.push(op.part)
    return
  }
  const current = parts[op.partIndex]
  if (op.kind === 'append_text' && isDeltaTextPart(current)) {
    parts[op.partIndex] = {
      ...current,
      text: current.text + op.delta,
      ...(op.state !== undefined ? { state: op.state } : {}),
    }
    return
  }
  if (op.kind === 'append_reasoning' && isDeltaReasoningPart(current)) {
    parts[op.partIndex] = {
      ...current,
      text: current.text + op.delta,
      ...(op.state !== undefined ? { state: op.state } : {}),
      ...(op.duration !== undefined ? { duration: op.duration } : {}),
    }
  }
}

/** Lists pending deltas for one segment row in sequence order. */
export function listStreamDeltas(
  ctx: QueryCtx,
  contentId: Id<'messageContents'>,
) {
  return ctx.db
    .query('streamDeltas')
    .withIndex('by_contentId_seq', (q) => q.eq('contentId', contentId))
    .collect()
}

/** Returns `row` with any pending stream deltas folded into `row.parts`. */
export async function hydrateSegmentDeltas(
  ctx: QueryCtx,
  row: Doc<'messageContents'> | null,
): Promise<Doc<'messageContents'> | null> {
  if (!row) return null
  const deltas = await listStreamDeltas(ctx, row._id)
  if (deltas.length === 0) return row
  return { ...row, parts: applyStreamDeltas(row.parts, deltas) }
}

/** Deletes all pending stream deltas for one segment row. */
export async function clearStreamDeltas(
  ctx: MutationCtx,
  contentId: Id<'messageContents'>,
) {
  const deltas = await listStreamDeltas(ctx, contentId)
  if (deltas.length === 0) return
  await Promise.all(deltas.map((delta) => ctx.db.delete(delta._id)))
}

/** Deletes any remaining stream deltas owned by a stream on teardown. */
export async function clearStreamDeltasForStream(
  ctx: MutationCtx,
  streamId: Id<'streams'>,
) {
  const deltas = await ctx.db
    .query('streamDeltas')
    .withIndex('by_streamId', (q) => q.eq('streamId', streamId))
    .collect()
  if (deltas.length === 0) return
  await Promise.all(deltas.map((delta) => ctx.db.delete(delta._id)))
}
