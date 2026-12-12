import { internal } from '../../_generated/api'
import type { MutationCtx, QueryCtx } from '../../_generated/server'
import type { Chunk, ReclaimArgs } from '../../validators/documents'

type Storage = ReclaimArgs['chunks'][number]

function marker(ctx: QueryCtx, part: Chunk['parts'][number]) {
  return ctx.db.query('documentRetentions').withIndex('part', q => q.eq('part', part))
    .unique()
}

/** Parts and their block index always move together. Count extra references once. */
export async function retain(ctx: MutationCtx, chunks: Chunk[]) {
  for (const chunk of chunks) {
    const row = await marker(ctx, chunk.parts[0])
    if (!row) {
      await ctx.db.insert('documentRetentions', { part: chunk.parts[0], extra: 1 })
    } else if (row.extra !== undefined) {
      await ctx.db.patch(row._id, { extra: row.extra + 1 })
    } else {
      // Invalidate any legacy scan that began before this new reference.
      await ctx.db.delete(row._id)
      await ctx.db.insert('documentRetentions', { part: row.part })
    }
  }
}

export function difference(chunks: Chunk[], other: Chunk[]) {
  const active = new Set(other.map(chunk => chunk.indexId))
  return chunks.filter(chunk => !active.has(chunk.indexId))
}

async function erase(ctx: MutationCtx, chunk: Pick<Chunk, 'indexId' | 'parts'>) {
  await ctx.db.delete(chunk.indexId)
  for (const part of chunk.parts) await ctx.db.delete(part)
}

export async function release(ctx: MutationCtx, chunks: Chunk[]) {
  const legacy: Storage[] = []
  for (const chunk of chunks) {
    const row = await marker(ctx, chunk.parts[0])
    if (!row) await erase(ctx, chunk)
    else if (row.extra === undefined) {
      legacy.push({ indexId: chunk.indexId, parts: chunk.parts, marker: row._id })
    } else if (row.extra === 1) await ctx.db.delete(row._id)
    else await ctx.db.patch(row._id, { extra: row.extra - 1 })
  }
  if (legacy.length) {
    await ctx.scheduler.runAfter(0, internal.documents._reclaim, {
      chunks: legacy,
      table: 'documentHeads',
      cursor: null,
    })
  }
}

/** Older markers have no count. Check live metadata in batches before reclaiming. */
export async function reclaim(ctx: MutationCtx, args: ReclaimArgs): Promise<void> {
  const { table, cursor } = args
  const result = await ctx.db.query(table).paginate({
    numItems: 32,
    cursor,
    maximumBytesRead: 2000000,
  })
  const live = new Set(result.page.flatMap(row => row.chunks.map(c => c.indexId)))
  const chunks = args.chunks.filter(chunk => !live.has(chunk.indexId))
  if (!chunks.length) return
  if (!result.isDone || table === 'documentHeads') {
    await ctx.scheduler.runAfter(0, internal.documents._reclaim, {
      chunks,
      table: result.isDone ? 'documentHistory' : table,
      cursor: result.isDone ? null : result.continueCursor,
    })
    return
  }
  for (const chunk of chunks) {
    if (!await ctx.db.get(chunk.marker)) continue
    for (const part of chunk.parts) {
      const old = await marker(ctx, part)
      if (old) await ctx.db.delete(old._id)
    }
    await erase(ctx, chunk)
  }
}
