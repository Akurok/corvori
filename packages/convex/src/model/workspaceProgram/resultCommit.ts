import * as ToolNames from '@cv/core/tool-names'
import { PROGRAM_LIMITS, unavailableProgramResult } from '@cv/core/workspace/program'
import type { Doc, Id } from '../../_generated/dataModel'
import type { MutationCtx } from '../../_generated/server'
import { error } from '../../errors'
import type { CommitProgramResultArgs } from '../../validators/programResults'
import { getProcessingSegmentRow, patchSegmentParts } from '../messageContents'
import { ownsExecution } from '../stream/execution'
import { renewStreamLease } from '../stream/lease'
import type { CellPart } from './parts'

/** Publishes a saved result and its reference in the same transaction. */
export async function commitProgramResult(
  ctx: MutationCtx,
  args: CommitProgramResultArgs,
) {
  const stream = await ctx.db.get(args.streamId)
  if (!ownsExecution(stream, args)) return false
  const row = await getProcessingSegmentRow(ctx, stream)
  if (row?.sessionId !== stream.sessionId) return false
  const part = (row.parts as CellPart[]).find(part =>
    part?.type === ToolNames.PROGRAM_PART && part.toolCallId === args.toolCallId
    && part.cellId === args.cellId && part.bootId === args.bootId
  )
  if (part?.state === 'output-available') return true
  if (part?.state !== 'input-available') return false

  assertResultSize(args)
  const { bytes, preview, storageId } = args
  const saved = storageId
    ? await bindResult(ctx, row, { ...args, storageId })
    : undefined
  if (storageId && saved === undefined) return false

  const output = saved
    ? { status: 'result_saved', id: `r${saved.number}`, bytes, preview }
    : unavailableProgramResult({ bytes, preview })
  const complete = {
    ...part,
    state: 'output-available',
    output: JSON.stringify(output),
    ...(saved && {
      outputRef: saved.storageId,
      programResultNumber: saved.number,
    }),
  }

  await patchSegmentParts(ctx, row.messageId, row,
    row.parts.map(item => item === part ? complete : item))
  await renewStreamLease(ctx, stream)

  return true
}

async function bindResult(
  ctx: MutationCtx,
  row: Doc<'messageContents'>,
  { bytes, storageId, toolCallId, cellId }: CommitProgramResultArgs & {
    storageId: Id<'_storage'>
  },
) {
  const existing = await ctx.db.query('programResults')
    .withIndex('by_messageId_version_call',
      q =>
        q.eq('messageId', row.messageId).eq('version', row.version)
          .eq('toolCallId', toolCallId))
    .unique()
  if (existing) {
    if (existing.cellId === cellId && existing.contentId === row._id) {
      return existing
    }
    return
  }

  const session = await ctx.db.get(row.sessionId)
  if (!session) return
  const number = (session.lastProgramResultNumber ?? 0) + 1
  await ctx.db.patch(session._id, { lastProgramResultNumber: number })
  await ctx.db.insert('programResults', {
    sessionId: session._id,
    messageId: row.messageId,
    contentId: row._id,
    version: row.version,
    toolCallId,
    cellId,
    number,
    storageId,
    bytes,
  })

  return { number, storageId }
}

function assertResultSize({ bytes, preview }: CommitProgramResultArgs) {
  const previewBytes = new TextEncoder().encode(preview).byteLength
  const valid = Number.isSafeInteger(bytes) && bytes > PROGRAM_LIMITS.payload
    && bytes <= PROGRAM_LIMITS.savedResult
    && previewBytes <= PROGRAM_LIMITS.resultPreview
  if (!valid) error('Invalid saved execute result size', 400)
}
