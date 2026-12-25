import { validBlocks } from '@cv/core/document-steps'
import { type Block, blockText } from '@cv/core/documents'
import { internal } from '../../_generated/api'
import type { Id } from '../../_generated/dataModel'
import type { MutationCtx } from '../../_generated/server'
import { error } from '../../errors'
import type { AuthMutationCtx } from '../../functions'
import type { Stage } from '../../validators/documents'
import { requirePage } from './access'
import { head, store } from './content'

export async function stage(
  ctx: AuthMutationCtx,
  args: Stage,
): Promise<Id<'documentStages'> | null> {
  const { documentId, revision, key, sequence } = args
  await requirePage(ctx, documentId, ctx.userId)
  if ((await head(ctx, documentId)).revision !== revision) return null
  const blocks: Block[] = JSON.parse(args.content)
  if (!validBlocks(blocks) || !blocks.length) error('Invalid content', 400)
  const chunks = await store(ctx, documentId, blocks)
  const preview = blocks.slice(0, 5).map(blockText).join('\n').slice(0, 384)
  const id = await ctx.db.insert('documentStages', {
    documentId,
    userId: ctx.userId,
    revision,
    key,
    sequence,
    chunks,
    preview,
  })
  await ctx.scheduler.runAfter(3600000, internal.documents._discard, { id })
  return id
}

/** Published revisions consume the staging row in the same mutation as the swap. */
export async function discard(ctx: MutationCtx, id: Id<'documentStages'>) {
  const batch = await ctx.db.get(id)
  if (!batch) return
  for (const chunk of batch.chunks) {
    await ctx.db.delete(chunk.indexId)
    for (const part of chunk.parts) await ctx.db.delete(part)
  }
  await ctx.db.delete(id)
}
