import type { Id } from '../../_generated/dataModel'
import type { QueryCtx } from '../../_generated/server'

/** Finds the selected version's change set when it has something to display. */
export async function visibleMessageChangeSet(
  ctx: QueryCtx,
  messageId: Id<'messages'>,
  version: number,
) {
  const row = await ctx.db
    .query('changeSets')
    .withIndex('by_messageId_version',
      (q) => q.eq('messageId', messageId).eq('version', version))
    .first()
  if (!row || row.phase === 'empty') return null

  // Capture is reserved before tools run and can finish without any edits.
  const pending = row.phase === 'capturing' || row.phase === 'queued'
  if (!row.fileCount && (pending || row.phase === 'ready')) return null

  // Publication can finish before the turn's terminal mutation commits.
  if (await ctx.db.get(row.streamId)) return null
  return row
}
