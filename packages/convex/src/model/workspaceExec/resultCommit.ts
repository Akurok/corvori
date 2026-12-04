import * as ToolNames from '@cv/core/tool-names'
import { EXEC_LIMITS, unavailableExecResult } from '@cv/core/workspace/exec'
import type { Doc, Id } from '../../_generated/dataModel'
import type { MutationCtx } from '../../_generated/server'
import { error } from '../../errors'
import type { CommitExecResultArgs } from '../../validators/execResults'
import { getProcessingSegmentRow, patchSegmentParts } from '../messageContents'
import { ownsExecution } from '../stream/execution'
import { renewStreamLease } from '../stream/lease'
import type { ScriptPart } from './parts'

/** Publishes a saved result and its reference in the same transaction. */
export async function commitExecResult(
  ctx: MutationCtx,
  args: CommitExecResultArgs,
) {
  const stream = await ctx.db.get(args.streamId)
  if (!ownsExecution(stream, args)) return false
  const row = await getProcessingSegmentRow(ctx, stream)
  if (row?.sessionId !== stream.sessionId) return false
  const part = (row.parts as ScriptPart[]).find(part =>
    part?.type === ToolNames.EXEC_TOOL_PART_TYPE
    && part.toolCallId === args.toolCallId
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
    : unavailableExecResult({ bytes, preview })
  const complete = {
    ...part,
    state: 'output-available',
    output: JSON.stringify(output),
    ...(saved && {
      outputRef: saved.storageId,
      execResultNumber: saved.number,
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
  { bytes, storageId, toolCallId, cellId }: CommitExecResultArgs & {
    storageId: Id<'_storage'>
  },
) {
  const existing = await ctx.db.query('execResults')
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
  const number = (session.lastExecResultNumber ?? 0) + 1
  await ctx.db.patch(session._id, { lastExecResultNumber: number })
  await ctx.db.insert('execResults', {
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

function assertResultSize({ bytes, preview }: CommitExecResultArgs) {
  const previewBytes = new TextEncoder().encode(preview).byteLength
  const valid = Number.isSafeInteger(bytes) && bytes > EXEC_LIMITS.payload
    && bytes <= EXEC_LIMITS.savedResult
    && previewBytes <= EXEC_LIMITS.resultPreview
  if (!valid) error('Invalid saved exec result size', 400)
}
