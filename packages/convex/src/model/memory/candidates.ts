import { MEMORY_MODEL_REVISION } from '@cv/core/memory-model'
import type { Infer } from 'convex/values'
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
  const semantic = []
  for (const id of args.hits) {
    const vec = await ctx.db.get(id)
    if (
      !vec || vec.agentId !== args.agentId
      || vec.model !== MEMORY_MODEL_REVISION
    ) continue
    const record = await ctx.db.get(vec.memoryId)
    if (record?.agentId === args.agentId && record.revision === vec.revision) {
      semantic.push(excerpt(record))
    }
  }
  return rankMemories([words.map(excerpt), semantic]).slice(0, 5)
}
