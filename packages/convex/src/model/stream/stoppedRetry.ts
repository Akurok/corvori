import type { Doc } from '../../_generated/dataModel'
import type { MutationCtx } from '../../_generated/server'
import { setSelectedVersion } from '../messageContents'
import { clearStreamDeltas } from './deltas'

/** Restores the prior version when a retry is cancelled before producing output. */
export async function restoreEmptyRetry(
  ctx: MutationCtx,
  stream: Doc<'streams'>,
  message: Doc<'messages'>,
  row: Doc<'messageContents'>,
) {
  if (stream.command.kind !== 'retry') return false
  if (row.segmentIndex !== 0) return false
  if (row.parts.some(hasOutput)) return false

  await setSelectedVersion(ctx, message, stream.command.previousVersion)
  await clearStreamDeltas(ctx, row._id)
  await ctx.db.delete(row._id)
  await ctx.db.patch(message._id, {
    status: 'done',
    activeSegmentIndex: undefined,
    versionCount: message.versionCount - 1,
  })
  return true
}

function hasOutput(part: unknown) {
  const value = part as { type?: string; text?: string }
  if (value.type === 'step-start') return false
  if (value.type === 'text' || value.type === 'reasoning') {
    return Boolean(value.text?.trim())
  }
  return true
}
