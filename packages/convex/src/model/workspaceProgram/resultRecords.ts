import * as ToolNames from '@cv/core/tool-names'
import { programResultNumber } from '@cv/core/workspace/program'
import type { Doc, Id } from '../../_generated/dataModel'
import type { MutationCtx, QueryCtx } from '../../_generated/server'
import type { LoadProgramResultArgs } from '../../validators/programResults'
import { ownsExecution } from '../stream/execution'
import type { CellPart } from './parts'

/** Locates the blob only through the session that owns the current execution. */
export async function savedProgramResult(
  ctx: QueryCtx,
  args: LoadProgramResultArgs,
) {
  const number = programResultNumber(args.id)
  if (number === undefined) return null

  const stream = await ctx.db.get(args.streamId)
  if (!ownsExecution(stream, args)) return null

  const ref = await ctx.db.query('programResults')
    .withIndex('by_sessionId_number',
      q => q.eq('sessionId', stream.sessionId).eq('number', number))
    .unique()
  if (!ref) return null

  const row = await ctx.db.get(ref.contentId)
  if (row?.sessionId !== stream.sessionId || !ownsResult(row, ref)) return null

  return { storageId: ref.storageId, bytes: ref.bytes }
}

function ownsResult(row: Doc<'messageContents'>, ref: Doc<'programResults'>) {
  return (row.parts as CellPart[]).some(part =>
    part?.type === ToolNames.PROGRAM_PART && part.toolCallId === ref.toolCallId
    && part.cellId === ref.cellId && part.state === 'output-available'
    && part.programResultNumber === ref.number
    && part.outputRef === ref.storageId
  )
}

export async function removeProgramResultForBlob(
  ctx: MutationCtx,
  storageId: Id<'_storage'>,
) {
  const ref = await ctx.db.query('programResults')
    .withIndex('by_storageId', q => q.eq('storageId', storageId)).unique()
  if (ref) await ctx.db.delete(ref._id)
}

export async function removeProgramResultsForMessage(
  ctx: MutationCtx,
  messageId: Id<'messages'>,
) {
  const refs = await ctx.db.query('programResults')
    .withIndex('by_messageId_version_call', q => q.eq('messageId', messageId))
    .collect()
  for (const ref of refs) await ctx.db.delete(ref._id)
}
