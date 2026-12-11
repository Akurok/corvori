import { MEMORY_MODEL_REVISION } from '@cv/core/memory-model'
import type { Infer } from 'convex/values'
import type { Doc, Id } from '../../_generated/dataModel'
import type { QueryCtx } from '../../_generated/server'
import type { memoryCandidatesArgs } from '../../validators/memories'
import { rankMemories } from './ranking'
import { excerpt } from './records'

export async function candidates(
  ctx: QueryCtx,
  args: Infer<typeof memoryCandidatesArgs>,
) {
  const words = args.keywords
    ? await ctx.db.query('agentMemories').withSearchIndex('text',
      q => q.search('text', args.keywords).eq('agentId', args.agentId)).take(10)
    : []
  const semantic = await semanticRecords(ctx, args.agentId, args.hits)
  return rankMemories([words.map(excerpt), semantic.map(excerpt)]).slice(0, 5)
}

/** Resolves ranked hits whose vectors still represent the current record. */
export async function semanticRecords(
  ctx: QueryCtx,
  agentId: Id<'agents'>,
  hits: Id<'memoryVectors'>[],
) {
  const records: Doc<'agentMemories'>[] = []
  for (const id of hits) {
    const vec = await ctx.db.get(id)
    if (
      !vec || vec.agentId !== agentId
      || vec.model !== MEMORY_MODEL_REVISION
    ) continue
    const record = await ctx.db.get(vec.memoryId)
    if (record?.agentId === agentId && record.revision === vec.revision) {
      records.push(record)
    }
  }
  return records
}
