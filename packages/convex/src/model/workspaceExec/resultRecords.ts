import * as ToolNames from '@cv/core/tool-names'
import { execResultNumber } from '@cv/core/workspace/exec'
import type { Doc, Id } from '../../_generated/dataModel'
import type { MutationCtx, QueryCtx } from '../../_generated/server'
import type { LoadExecResultArgs } from '../../validators/execResults'
import { ownsExecution } from '../stream/execution'
import type { ScriptPart } from './parts'

/** Locates the blob only through the session that owns the current execution. */
export async function savedExecResult(
  ctx: QueryCtx,
  args: LoadExecResultArgs,
) {
  const number = execResultNumber(args.id)
  if (number === undefined) return null

  const stream = await ctx.db.get(args.streamId)
  if (!ownsExecution(stream, args)) return null

  const ref = await ctx.db.query('execResults')
    .withIndex('by_sessionId_number',
      q => q.eq('sessionId', stream.sessionId).eq('number', number))
    .unique()
  if (!ref) return null

  const row = await ctx.db.get(ref.contentId)
  if (row?.sessionId !== stream.sessionId || !ownsResult(row, ref)) return null

  return { storageId: ref.storageId, bytes: ref.bytes }
}

function ownsResult(row: Doc<'messageContents'>, ref: Doc<'execResults'>) {
  const owner = (row.parts as ScriptPart[]).find(part =>
    part?.type === ToolNames.EXEC_TOOL_PART_TYPE
    && part.toolCallId === ref.toolCallId
    && part.cellId === ref.cellId
  )
  if (ref.sequence !== undefined) {
    return owner?.storedExecResults?.some(result =>
      result.number === ref.number && result.storageId === ref.storageId
    )
  }
  return owner?.state === 'output-available'
    && owner.execResultNumber === ref.number && owner.outputRef === ref.storageId
}

export async function removeExecResultForBlob(
  ctx: MutationCtx,
  storageId: Id<'_storage'>,
) {
  const ref = await ctx.db.query('execResults')
    .withIndex('by_storageId', q => q.eq('storageId', storageId)).unique()
  if (ref) await ctx.db.delete(ref._id)
}

export async function removeExecResultsForMessage(
  ctx: MutationCtx,
  messageId: Id<'messages'>,
) {
  const refs = await ctx.db.query('execResults')
    .withIndex('by_messageId_version_call', q => q.eq('messageId', messageId))
    .collect()
  for (const ref of refs) await ctx.db.delete(ref._id)
}
