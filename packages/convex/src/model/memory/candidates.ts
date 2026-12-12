import type { Infer } from 'convex/values'
import type { Doc, Id } from '../../_generated/dataModel'
import type { QueryCtx } from '../../_generated/server'
import type { memorySemanticResultsArgs } from '../../validators/memories'
import { excerpt } from './records'
import { active, settings } from './vectors'

export async function candidates(
  ctx: QueryCtx,
  args: Infer<typeof memorySemanticResultsArgs>,
) {
  const semantic = await semanticRecords(ctx, args.agentId, args.hits)
  return semantic.map(excerpt).slice(0, 5)
}

/** Resolves ranked hits whose vectors still represent the current record. */
export async function semanticRecords(
  ctx: QueryCtx,
  agentId: Id<'agents'>,
  hits: Id<'memoryVectors'>[],
) {
  const index = active(await settings(ctx))
  if (!index) return []
  const records: Doc<'agentMemories'>[] = []
  for (const id of hits) {
    const vec = await ctx.db.get(id)
    if (
      !vec || vec.agentId !== agentId
      || vec.generation !== index.generation || vec.pending
      || vec.modelRevision !== index.modelRevision
    ) continue
    const record = await ctx.db.get(vec.memoryId)
    if (record?.agentId === agentId && record.revision === vec.revision) {
      records.push(record)
    }
  }
  return records
}
