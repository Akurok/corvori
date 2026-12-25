import type { MutationCtx, QueryCtx } from '../../_generated/server'
import type { Chunk } from '../../validators/documents'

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
    } else {
      await ctx.db.patch(row._id, { extra: row.extra + 1 })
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
  for (const chunk of chunks) {
    const row = await marker(ctx, chunk.parts[0])
    if (!row) await erase(ctx, chunk)
    else if (row.extra === 1) await ctx.db.delete(row._id)
    else await ctx.db.patch(row._id, { extra: row.extra - 1 })
  }
}
