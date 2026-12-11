'use node'

import { MEMORY_PAGE_SIZE } from '@cv/core/memory-model'

import { api, internal } from '../../_generated/api'
import type { Id } from '../../_generated/dataModel'
import type { ActionCtx } from '../../_generated/server'
import { error } from '../../errors'
import type { IndexMemoryArgs, MemoryExcerpt, MemorySemanticSearchArgs } from '../../validators/memories'
import { postSidecar } from '../sidecar'
import { keywordQuery, semanticMatches } from './ranking'

async function vectorHits(
  ctx: ActionCtx,
  agentId: Id<'agents'>,
  text: string,
  limit: number,
) {
  const vector = await postSidecar<number[]>('/embeddings', {
    kind: 'query',
    text: text.slice(0, 8192),
  }, AbortSignal.timeout(8000))
  const hits = await ctx.vectorSearch('memoryVectors', 'semantic', {
    vector,
    limit,
    filter: q => q.eq('agentId', agentId),
  })
  return semanticMatches(hits).map(hit => hit._id)
}

/** Searches only the vectors in a bank the current user owns. */
export async function searchByMeaning(
  ctx: ActionCtx,
  { agentId, query }: MemorySemanticSearchArgs,
): Promise<Id<'memoryVectors'>[]> {
  const { page } = await ctx.runQuery(api.memories.list, {
    agentId,
    paginationOpts: { cursor: null, numItems: 1 },
  })
  const text = query.trim()
  if (!text || !page.length) return []

  try {
    return await vectorHits(ctx, agentId, text, MEMORY_PAGE_SIZE)
  } catch {
    error('Semantic search is unavailable. Try again or use keyword search.', 503)
  }
}

export async function search(
  ctx: ActionCtx,
  agentId: Id<'agents'>,
  query: string,
): Promise<MemoryExcerpt[]> {
  if (!query.trim()) return []
  if (!await ctx.runQuery(internal.memories._hasRecords, { agentId })) return []
  // Keep the full-text search available during a sidecar outage.
  const hits = await vectorHits(ctx, agentId, query, 10).catch(() => [])
  return ctx.runQuery(internal.memories._candidates, {
    agentId,
    keywords: keywordQuery(query),
    hits,
  })
}

export async function indexMemory(
  ctx: ActionCtx,
  args: IndexMemoryArgs,
): Promise<void> {
  const record = await ctx.runQuery(internal.memories._get, { id: args.id })
  if (!record || record.revision !== args.revision) return
  try {
    const embedding = await postSidecar<number[]>('/embeddings', {
      kind: 'passage',
      text: record.text,
    }, AbortSignal.timeout(30000))
    await ctx.runMutation(internal.memories._installVector, {
      id: args.id,
      revision: args.revision,
      embedding,
    })
  } catch {
    // A restart or temporary outage must not leave the current revision unindexed.
    const attempt = Math.min((args.attempt ?? 0) + 1, 10)
    await ctx.scheduler.runAfter(1000 * 2 ** attempt,
      internal.actions.memories._index, { ...args, attempt })
  }
}
