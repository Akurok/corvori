'use node'

import { internal } from '../../_generated/api'
import type { Id } from '../../_generated/dataModel'
import type { ActionCtx } from '../../_generated/server'
import type { IndexMemoryArgs, MemoryExcerpt } from '../../validators/memories'
import { postSidecar } from '../sidecar'
import { keywordQuery, semanticMatches } from './ranking'

async function vectorHits(ctx: ActionCtx, agentId: Id<'agents'>, text: string) {
  try {
    const vector = await postSidecar<number[]>('/embeddings', {
      kind: 'query',
      text: text.slice(0, 8192),
    }, AbortSignal.timeout(8000))
    const hits = await ctx.vectorSearch('memoryVectors', 'semantic', {
      vector,
      limit: 10,
      filter: q => q.eq('agentId', agentId),
    })
    return semanticMatches(hits).map(hit => hit._id)
  } catch {
    // The full-text index remains available during a sidecar outage.
    return []
  }
}

export async function search(
  ctx: ActionCtx,
  agentId: Id<'agents'>,
  query: string,
): Promise<MemoryExcerpt[]> {
  if (!query.trim()) return []
  if (!await ctx.runQuery(internal.memories._hasRecords, { agentId })) return []
  const hits = await vectorHits(ctx, agentId, query)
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
