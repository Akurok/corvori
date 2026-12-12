import { applyStep, validBlocks } from '@cv/core/document-steps'
import { type Block, blockId, blockText, CHUNK_BYTES, chunkBlocks, describeBlocks, encoder, paragraph } from '@cv/core/documents'
import type { Doc, Id } from '../../_generated/dataModel'
import type { MutationCtx, QueryCtx } from '../../_generated/server'
import { error } from '../../errors'
import type { AuthMutationCtx, AuthQueryCtx } from '../../functions'
import type { Chunk, Save } from '../../validators/documents'
import { type PageId, requirePage, type UserId } from './access'
import { difference, release, retain } from './retention'

export type Head = Doc<'documentHeads'>
export async function head(ctx: QueryCtx, id: PageId) {
  const found = await ctx.db.query('documentHeads').withIndex('page',
    q => q.eq('documentId', id)).unique()
  if (!found) error('Document unavailable', 404)
  return found
}

export async function locate(ctx: QueryCtx, current: Head, uid: string) {
  for (const [index, chunk] of current.chunks.entries()) {
    if ((await ctx.db.get(chunk.indexId))?.ids.includes(uid)) return index
  }
  return null
}

export async function load(ctx: QueryCtx, chunks: Chunk[]) {
  const blocks: Block[] = []
  for (const chunk of chunks) {
    const parts = await Promise.all(chunk.parts.map(id => ctx.db.get(id)))
    if (parts.some(part => !part)) error('Page data unavailable', 409)
    blocks.push(...JSON.parse(parts.map(part => part!.body).join('')))
  }
  return blocks
}

export async function store(ctx: MutationCtx, documentId: PageId, blocks: Block[]) {
  const chunks: Chunk[] = []
  for (const group of chunkBlocks(blocks)) {
    const content = JSON.stringify(group)
    const parts: Id<'documentParts'>[] = []
    // Bound every stored fragment even for a single very large Unicode block.
    const stride = encoder.encode(content).length <= CHUNK_BYTES
      ? content.length
      : CHUNK_BYTES / 3 | 0
    let start = 0
    while (start < content.length) {
      let end = Math.min(start + stride, content.length)
      if (/[\uD800-\uDBFF]/.test(content.charAt(end - 1))) end--
      const body = content.slice(start, end)
      parts.push(await ctx.db.insert('documentParts', { documentId, body }))
      start = end
    }
    const indexId = await ctx.db.insert('documentBlockIndex', { ids: group.map(blockId) })
    chunks.push({ indexId, parts, ...describeBlocks(group) })
  }
  return chunks
}

export async function publish(
  ctx: MutationCtx,
  current: Head,
  chunks: Chunk[],
  preview: string,
  lastWrite?: string,
) {
  const seen = new Set<string>()
  for (const chunk of chunks) {
    const index = await ctx.db.get(chunk.indexId)
    if (!index) error('Missing block index', 409)
    for (const id of index.ids) {
      if (seen.has(id)) error('Repeated block identity', 409)
      seen.add(id)
    }
  }
  await release(ctx, difference(current.chunks, chunks))
  const revision = current.revision + 1
  await ctx.db.patch(current._id, { chunks, preview, revision, lastWrite })
  await ctx.db.patch(current.documentId, { preview, updatedAt: Date.now() })
  return revision
}

export async function commit(
  ctx: MutationCtx,
  current: Head,
  blocks: Block[],
  start = 0,
  end = current.chunks.length,
  key?: string,
) {
  const chunks = current.chunks.slice()
  if (!blocks.length && end - start === chunks.length) blocks = [paragraph()]
  const next = await store(ctx, current.documentId, blocks)
  chunks.splice(start, end - start, ...next)
  const first = start > 0
    ? []
    : blocks.length
    ? blocks
    : await load(ctx, chunks.slice(0, 1))
  const preview = start > 0
    ? current.preview
    : first.slice(0, 5).map(blockText).join('\n').slice(0, 384)
  const revision = await publish(ctx, current, chunks, preview, key)
  return { revision, chunks: next }
}

export async function save(ctx: AuthMutationCtx, args: Save) {
  const { documentId, content, key, revision, start, end } = args
  await requirePage(ctx, documentId, ctx.userId)
  const current = await head(ctx, documentId)
  if (current.revision !== revision) return null
  if (
    !Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end <= start
    || end > current.chunks.length
  ) error('Invalid range', 400)
  if (args.stages) {
    if (!args.stages.length) error('Missing staged changes', 409)
    const next: Chunk[] = []
    let preview = current.preview
    for (const [sequence, id] of args.stages.entries()) {
      const batch = await ctx.db.get(id)
      if (
        !batch || batch.documentId !== documentId || batch.userId !== ctx.userId
        || batch.key !== key || batch.revision !== revision || batch.sequence !== sequence
      ) error('Invalid staged changes', 409)
      if (start === 0 && sequence === 0) preview = batch.preview
      next.push(...batch.chunks)
      await ctx.db.delete(id)
    }
    const chunks = current.chunks.slice()
    chunks.splice(start, end - start, ...next)
    return { chunks: next, revision: await publish(ctx, current, chunks, preview, key) }
  }
  const blocks: Block[] = args.step
    ? applyStep(await load(ctx, current.chunks.slice(start, end)), content)
    : JSON.parse(content)
  if (!validBlocks(blocks)) error('Invalid document content', 400)
  return commit(ctx, current, blocks, start, end, key)
}

export async function readWindow(
  ctx: AuthQueryCtx,
  args: Pick<Save, 'documentId' | 'start' | 'end'>,
) {
  const { documentId, start, end } = args
  await requirePage(ctx, documentId, ctx.userId)
  const current = await head(ctx, documentId)
  const chunks = current.chunks.slice(start, end)
  return {
    revision: current.revision,
    start,
    content: JSON.stringify(await load(ctx, chunks)),
  }
}

export async function checkpoint(
  ctx: MutationCtx,
  current: Head,
  author: UserId,
  title: string,
) {
  const { chunks, preview, documentId } = current
  await retain(ctx, chunks)
  return ctx.db.insert('documentHistory', {
    chunks,
    documentId,
    preview,
    title: title.slice(0, 160),
    author,
  })
}

export async function restore(ctx: AuthMutationCtx, id: Id<'documentHistory'>) {
  const snapshot = await ctx.db.get(id)
  if (!snapshot) error('Checkpoint missing', 404)
  await requirePage(ctx, snapshot.documentId, ctx.userId)
  const current = await head(ctx, snapshot.documentId)
  await checkpoint(ctx, current, ctx.userId, 'Before restore')
  await retain(ctx, difference(snapshot.chunks, current.chunks))
  await publish(ctx, current, snapshot.chunks, snapshot.preview)
}
