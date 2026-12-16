'use node'

import { MEMORY_PAGE_SIZE, MEMORY_QUERY_LIMIT, memoryModels } from '@cv/core/memory-model'

import { api, internal } from '../../_generated/api'
import type { Id } from '../../_generated/dataModel'
import type { ActionCtx } from '../../_generated/server'
import { error } from '../../errors'
import type { MemoryExcerpt, MemorySemanticSearchArgs } from '../../validators/memories'
import type { MemoryIndex } from '../../validators/memoryModels'
import { postSidecar } from '../sidecar'
import { semanticMatches } from './ranking'
import { scope } from './vectors'

async function vectorHits(
  ctx: ActionCtx,
  agentId: Id<'agents'>,
  text: string,
  limit: number,
  automatic = false,
  preloadedIndex?: MemoryIndex | null,
) {
  if (preloadedIndex === null) return []
  const index = preloadedIndex !== undefined
    ? preloadedIndex
    : await ctx.runQuery(internal.memories._searchIndex, { agentId })
  if (!index) return []
  const vector = await postSidecar<number[]>('/embeddings', {
    kind: 'query',
    model: index.model,
    revision: index.modelRevision,
    text: text.slice(0, MEMORY_QUERY_LIMIT),
  }, AbortSignal.timeout(automatic ? 3500 : 8000))
  const hits = await ctx.vectorSearch('memoryVectors', index.model, {
    vector,
    limit,
    filter: q => q.eq('scope', scope(agentId, index)),
  })
  return semanticMatches(hits, memoryModels[index.model]).map(hit => hit._id)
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
  automatic = false,
  preloadedIndex?: MemoryIndex | null,
): Promise<MemoryExcerpt[]> {
  if (!query.trim()) return []
  const hits = await vectorHits(
    ctx,
    agentId,
    query,
    10,
    automatic,
    preloadedIndex,
  ).catch(() => {
    if (!automatic) error('Semantic search is unavailable.', 503)
    return []
  })
  if (!hits.length) return []
  return ctx.runQuery(internal.memories._candidates, { agentId, hits })
}
