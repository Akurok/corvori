import * as ToolNames from '@cv/core/tool-names'
import { EXEC_LIMITS, unavailableExecResult } from '@cv/core/workspace/exec'
import type { Doc, Id } from '../../_generated/dataModel'
import type { MutationCtx } from '../../_generated/server'
import { error } from '../../errors'
import type { CommitExecResultArgs, ExecResultCell, ReserveExecResultsArgs } from '../../validators/execResults'
import { getProcessingSegmentRow, patchSegmentParts } from '../messageContents'
import { ownsExecution } from '../stream/execution'
import { renewStreamLease } from '../stream/lease'
import type { ScriptPart } from './parts'

/** Reserves IDs before transferring blobs and reuses them on resumed calls. */
export async function reserveExecResults(
  ctx: MutationCtx,
  args: ReserveExecResultsArgs,
) {
  const { cellId, sequences } = args
  if (
    sequences.length > EXEC_LIMITS.concurrent
    || !sequences.every(isStoreSequence)
  ) error('Invalid saved exec result sequence', 400)

  const target = await resultTarget(ctx, args)
  if (target?.part.state !== 'input-available') return false

  const { row } = target
  const reservations = { ...row.execResultReservations?.[cellId] }
  const missing = [...new Set(sequences)].filter(sequence =>
    reservations[sequence] === undefined
  ).sort((a, b) => a - b)
  if (!missing.length) return true

  const first = await allocateNumbers(ctx, row.sessionId, missing.length)
  if (first === undefined) return false
  missing.forEach((sequence, index) => {
    reservations[sequence] = first + index
  })
  await ctx.db.patch(row._id, {
    execResultReservations: {
      ...row.execResultReservations,
      [cellId]: reservations,
    },
  })

  return true
}

/** Publishes a saved result and its reference in the same transaction. */
export async function commitExecResult(
  ctx: MutationCtx,
  args: CommitExecResultArgs,
) {
  const target = await resultTarget(ctx, args)
  if (!target) return false

  const { stream, row, part } = target
  if (args.sequence === undefined && part.state === 'output-available') {
    return true
  }
  if (part.state !== 'input-available') return false

  assertResultSize(args)
  const saved = await bindResult(ctx, row, args)
  if (!saved && (args.storageId || args.sequence !== undefined)) return false

  const next = args.sequence !== undefined && saved
    ? appendStore(part, saved)
    : completeResult(part, args, saved)
  if (next !== part) {
    await patchSegmentParts(ctx, row.messageId, row,
      row.parts.map(item => item === part ? next : item))
  }
  await renewStreamLease(ctx, stream)

  return args.sequence !== undefined && saved ? `r${saved.number}` : true
}

async function resultTarget(ctx: MutationCtx, args: ExecResultCell) {
  const stream = await ctx.db.get(args.streamId)
  if (!ownsExecution(stream, args)) return
  const row = await getProcessingSegmentRow(ctx, stream)
  if (row?.sessionId !== stream.sessionId) return
  const part = (row.parts as ScriptPart[]).find(part =>
    part?.type === ToolNames.EXEC_TOOL_PART_TYPE
    && part.toolCallId === args.toolCallId
    && part.cellId === args.cellId && part.bootId === args.bootId
  )
  if (part) return { stream, row, part }
}

type SavedResultRef = Pick<Doc<'execResults'>, 'number' | 'storageId'>

function appendStore(part: ScriptPart, { number, storageId }: SavedResultRef) {
  const refs = part.storedExecResults ?? []
  if (refs.some(ref => ref.number === number)) return part
  const storedExecResults = [...refs, { number, storageId }]
    .sort((a, b) => a.number - b.number)
  return { ...part, storedExecResults }
}

function completeResult(
  part: ScriptPart,
  { bytes, preview }: CommitExecResultArgs,
  saved?: SavedResultRef,
) {
  const output = saved
    ? { status: 'result_saved', id: `r${saved.number}`, bytes, preview }
    : unavailableExecResult({ bytes, preview })
  return {
    ...part,
    state: 'output-available',
    output: JSON.stringify(output),
    ...(saved && {
      outputRef: saved.storageId,
      execResultNumber: saved.number,
    }),
  }
}

async function bindResult(
  ctx: MutationCtx,
  row: Doc<'messageContents'>,
  { bytes, storageId, toolCallId, cellId, sequence }: CommitExecResultArgs,
) {
  const existing = await ctx.db.query('execResults')
    .withIndex('by_messageId_version_call',
      q =>
        q.eq('messageId', row.messageId).eq('version', row.version)
          .eq('toolCallId', toolCallId).eq('sequence', sequence))
    .unique()
  if (existing) {
    if (existing.cellId === cellId && existing.contentId === row._id) {
      return existing
    }
    return
  }
  if (!storageId) return

  const number = sequence === undefined
    ? await allocateNumbers(ctx, row.sessionId, 1)
    : row.execResultReservations?.[cellId]?.[sequence]
  if (number === undefined) return

  await ctx.db.insert('execResults', {
    sessionId: row.sessionId,
    messageId: row.messageId,
    contentId: row._id,
    version: row.version,
    toolCallId,
    cellId,
    ...(sequence !== undefined && { sequence }),
    number,
    storageId,
    bytes,
  })

  return { number, storageId }
}

async function allocateNumbers(
  ctx: MutationCtx,
  sessionId: Id<'sessions'>,
  count: number,
) {
  const session = await ctx.db.get(sessionId)
  if (!session) return
  const last = session.lastExecResultNumber ?? 0
  await ctx.db.patch(sessionId, { lastExecResultNumber: last + count })
  return last + 1
}

function isStoreSequence(sequence: number) {
  return Number.isSafeInteger(sequence) && sequence >= 1
    && sequence <= EXEC_LIMITS.calls
}

function assertResultSize({ bytes, preview, sequence }: CommitExecResultArgs) {
  const previewBytes = new TextEncoder().encode(preview).byteLength
  const min = sequence === undefined ? EXEC_LIMITS.payload + 1 : 1
  const valid = Number.isSafeInteger(bytes) && bytes >= min
    && bytes <= EXEC_LIMITS.savedResult
    && previewBytes <= EXEC_LIMITS.resultPreview
  const validSequence = sequence === undefined || isStoreSequence(sequence)
  if (!valid || !validSequence) error('Invalid saved exec result', 400)
}
