import { MEMORY_MODEL_REVISION, MEMORY_PAGE_SIZE, MEMORY_TEXT_LIMIT, MEMORY_VECTOR_DIMENSIONS } from '@cv/core/memory-model'
import type { Infer } from 'convex/values'

import { internal } from '../../_generated/api'
import type { Doc, Id } from '../../_generated/dataModel'
import type { MutationCtx, QueryCtx } from '../../_generated/server'
import { error } from '../../errors'
import type { AuthQueryCtx } from '../../functions'
import type { installVectorArgs, MemoryChange, MemoryListArgs } from '../../validators/memories'
import { requireOwnedAgent } from '../session/sessionAccess'

export async function listMemories(
  ctx: AuthQueryCtx,
  { agentId, search, paginationOpts }: MemoryListArgs,
) {
  await requireOwnedAgent(ctx, agentId)
  const text = search?.slice(0, MEMORY_TEXT_LIMIT).trim()
  // Convex full-text search accepts up to 16 terms per query.
  const keywords = text?.match(/[\p{Alphabetic}\p{N}]+/gu)
    ?.slice(0, 16).join(' ')
  if (text && !keywords) return { page: [], isDone: true, continueCursor: '' }

  const memories = ctx.db.query('agentMemories')
  const page = {
    ...paginationOpts,
    numItems: Math.min(paginationOpts.numItems, MEMORY_PAGE_SIZE),
  }
  if (keywords) {
    return memories
      .withSearchIndex('text', (q) => q.search('text', keywords).eq('agentId', agentId))
      .paginate(page)
  }

  return memories
    .withIndex('by_agent_updated', (q) => q.eq('agentId', agentId))
    .order('desc')
    .paginate({ ...page, maximumRowsRead: 100 })
}

export function excerpt(record: Doc<'agentMemories'>) {
  return { id: record._id, text: record.text, revision: record.revision }
}

function cleanText(text: string) {
  const clean = text.trim()
  if (!clean || clean.length > MEMORY_TEXT_LIMIT) {
    error(`Memory must contain 1–${MEMORY_TEXT_LIMIT} characters`, 400)
  }
  return clean
}

function vectorFor(ctx: QueryCtx, id: Id<'agentMemories'>) {
  return ctx.db.query('memoryVectors').withIndex('by_memory',
    q => q.eq('memoryId', id)).unique()
}

export async function removeMemory(ctx: MutationCtx, id: Id<'agentMemories'>) {
  const vector = await vectorFor(ctx, id)
  if (vector) await ctx.db.delete(vector._id)
  await ctx.db.delete(id)
}

export async function changeMemory(
  ctx: MutationCtx,
  agentId: Id<'agents'>,
  change: MemoryChange,
) {
  let id: Id<'agentMemories'>
  let revision = 1
  if (change.kind === 'add') {
    id = await ctx.db.insert('agentMemories', {
      agentId,
      text: cleanText(change.text),
      updatedAt: Date.now(),
      revision,
    })
  } else {
    id = change.id
    const record = await ctx.db.get(id)
    if (!record || record.agentId !== agentId) {
      error('Memory not found', 404)
    }
    if (record.revision !== change.revision) {
      error('Memory changed. Read the current record before editing.', 409)
    }
    if (change.kind === 'delete') {
      await removeMemory(ctx, id)
      return id
    }
    revision = record.revision + 1
    const vector = await vectorFor(ctx, id)
    if (vector) await ctx.db.delete(vector._id)
    await ctx.db.patch(id, {
      text: cleanText(change.text),
      revision,
      updatedAt: Date.now(),
    })
  }
  await ctx.scheduler.runAfter(0, internal.actions.memories._index, {
    id,
    revision,
  })
  return id
}

export async function installVector(
  ctx: MutationCtx,
  args: Infer<typeof installVectorArgs>,
) {
  const record = await ctx.db.get(args.id)
  if (record?.revision !== args.revision) return
  if (
    args.embedding.length !== MEMORY_VECTOR_DIMENSIONS
    || !args.embedding.every(Number.isFinite)
  ) error('Invalid embedding', 400)

  const existing = await vectorFor(ctx, args.id)
  const data = {
    agentId: record.agentId,
    memoryId: record._id,
    revision: record.revision,
    model: MEMORY_MODEL_REVISION,
    embedding: args.embedding,
  }
  if (existing) await ctx.db.replace(existing._id, data)
  else await ctx.db.insert('memoryVectors', data)
}

/** Removes vectors and records in bounded transactions after agent deletion. */
export async function cleanBank(ctx: MutationCtx, agentId: Id<'agents'>) {
  const rows = await ctx.db.query('agentMemories').withIndex('by_agent_updated',
    q => q.eq('agentId', agentId)).take(100)
  for (const row of rows) await removeMemory(ctx, row._id)
  if (rows.length === 100) {
    await ctx.scheduler.runAfter(0, internal.memories._clean, { agentId })
  }
}
