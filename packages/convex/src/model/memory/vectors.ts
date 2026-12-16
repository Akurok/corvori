import { memoryModels } from '@cv/core/memory-model'
import { isMemoryTool } from '@cv/core/tool-names'
import type { Infer } from 'convex/values'
import { internal } from '../../_generated/api'
import type { Doc, Id } from '../../_generated/dataModel'
import type { MutationCtx, QueryCtx } from '../../_generated/server'
import { error } from '../../errors'
import type { IndexMemoryArgs, installVectorArgs } from '../../validators/memories'
import type { MemoryIndex } from '../../validators/memoryModels'

export function settings(ctx: QueryCtx) {
  return ctx.db.query('memorySettings').unique()
}

export function active(state: Doc<'memorySettings'> | null) {
  const index = state?.selected
  if (!state?.enabled || !index) return
  return index.modelRevision === memoryModels[index.model].revision ? index : undefined
}

export async function memoryReady(ctx: QueryCtx, agent: Doc<'agents'>) {
  return (await memoryState(ctx, agent)).ready
}

/** Resolves memory readiness and active search index in one pass for stream setup. */
export async function memoryState(ctx: QueryCtx, agent: Doc<'agents'>) {
  const usesMemory = agent.memoriesEnabled || agent.tools?.some(isMemoryTool)
  if (!usesMemory) return { ready: false, searchIndex: null }

  const index = active(await settings(ctx))
  if (!index) return { ready: false, searchIndex: null }
  if (!agent.memoriesEnabled) return { ready: true, searchIndex: null }

  const record = await ctx.db
    .query('agentMemories')
    .withIndex('by_agent_updated', (q) => q.eq('agentId', agent._id))
    .first()
  return { ready: true, searchIndex: record ? index : null }
}

export function scope(agentId: Id<'agents'>, index: MemoryIndex) {
  return agentId + ':' + index.generation
}

export async function invalidate(ctx: MutationCtx, id: Id<'agentMemories'>) {
  const vectors = await ctx.db.query('memoryVectors')
    .withIndex('by_memory', q => q.eq('memoryId', id)).collect()
  for (const vector of vectors) await ctx.db.delete(vector._id)
}

/** Missing vectors double as durable work items until their embedding arrives. */
export async function enqueue(
  ctx: MutationCtx,
  record: Doc<'agentMemories'>,
  index: MemoryIndex,
) {
  const existing = await ctx.db.query('memoryVectors').withIndex('by_memory',
    q => q.eq('memoryId', record._id).eq('generation', index.generation)).unique()
  if (existing) return !existing.pending
  await pendingVector(ctx, record, index)
  return false
}

function pendingVector(
  ctx: MutationCtx,
  record: Doc<'agentMemories'>,
  index: MemoryIndex,
) {
  return ctx.db.insert('memoryVectors', {
    ...index,
    memoryId: record._id,
    agentId: record.agentId,
    revision: record.revision,
    scope: scope(record.agentId, index),
    pending: true,
  })
}

export async function indexChange(ctx: MutationCtx, id: Id<'agentMemories'>) {
  const state = await settings(ctx)
  const current = active(state)
  const target = state?.operation?.target
  if (!current && !target) return
  const record = await ctx.db.get(id)
  if (!record) return
  if (target) await enqueue(ctx, record, target)
  if (current) {
    const vectorId = await pendingVector(ctx, record, current)
    await scheduleUpdate(ctx, vectorId, 0)
  }
}

/** A durable mutation checks for an interrupted action before retrying it. */
async function scheduleUpdate(
  ctx: MutationCtx,
  id: Id<'memoryVectors'>,
  attempt: number,
) {
  await ctx.scheduler.runAfter(0, internal.actions.memories._index, { id })
  await ctx.scheduler.runAfter(30000 * 2 ** attempt, internal.memories._retryIndex, {
    id,
    attempt: Math.min(attempt + 1, 5),
  })
}

export async function retryIndex(ctx: MutationCtx, { id, attempt = 0 }: IndexMemoryArgs) {
  if (await workItem(ctx, id)) await scheduleUpdate(ctx, id, attempt)
}

export async function workItem(
  ctx: QueryCtx,
  id: Id<'memoryVectors'>,
  operation?: string,
) {
  const state = await settings(ctx)
  const op = state?.operation
  if (operation && operation !== op?.id) return
  const index = operation ? op?.target : active(state)
  if (!index) return
  const vector = await ctx.db.get(id)
  if (!vector?.pending || index.generation !== vector.generation) return
  const record = await ctx.db.get(vector.memoryId)
  if (!record || record.revision !== vector.revision) return
  return { model: index.model, revision: index.modelRevision, text: record.text }
}

export async function installVector(
  ctx: MutationCtx,
  args: Infer<typeof installVectorArgs>,
) {
  const item = await workItem(ctx, args.id, args.operation)
  if (!item) return false

  const { embedding } = args
  if (
    embedding.length !== memoryModels[item.model].dimensions
    || !embedding.every(Number.isFinite)
  ) error('Invalid embedding', 400)

  await ctx.db.patch(args.id, { pending: false, [item.model]: embedding })
  return true
}

export async function cleanGeneration(
  ctx: MutationCtx,
  { generation }: { generation: string },
) {
  const state = await settings(ctx)
  if (
    state?.selected?.generation === generation
    || state?.operation?.target.generation === generation
  ) return

  const rows = await ctx.db.query('memoryVectors').withIndex('by_generation',
    q => q.eq('generation', generation)).take(64)
  for (const row of rows) await ctx.db.delete(row._id)
  if (rows.length === 64) {
    await ctx.scheduler.runAfter(0, internal.memories._cleanGeneration, { generation })
  }
}
