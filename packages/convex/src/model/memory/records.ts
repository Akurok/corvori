import { MEMORY_PAGE_SIZE, MEMORY_TEXT_LIMIT } from '@cv/core/memory-model'

import { internal } from '../../_generated/api'
import type { Doc, Id } from '../../_generated/dataModel'
import type { MutationCtx } from '../../_generated/server'
import { error } from '../../errors'
import type { AuthMutationCtx, AuthQueryCtx } from '../../functions'
import type { MemoryChange, MemoryChangesArgs, MemoryListArgs } from '../../validators/memories'
import { requireOwnedAgent } from '../session/sessionAccess'
import { indexChange, invalidate } from './vectors'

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

export async function removeMemory(ctx: MutationCtx, id: Id<'agentMemories'>) {
  await invalidate(ctx, id)
  await ctx.db.delete(id)
}

/** Commit a settings draft in one transaction, including all index updates. */
export async function applyChanges(
  ctx: AuthMutationCtx,
  { agentId, changes }: MemoryChangesArgs,
) {
  await requireOwnedAgent(ctx, agentId)
  for (const change of changes) await changeMemory(ctx, agentId, change)
}

export async function changeMemory(
  ctx: MutationCtx,
  agentId: Id<'agents'>,
  change: MemoryChange,
) {
  if (change.kind === 'add') {
    const id = await ctx.db.insert('agentMemories', {
      agentId,
      text: cleanText(change.text),
      updatedAt: Date.now(),
      revision: 1,
    })
    await indexChange(ctx, id)
    return { id }
  }

  const { text: previousText, revision } = await requireCurrentMemory(
    ctx, agentId, change,
  )
  const { id } = change
  if (change.kind === 'delete') {
    await removeMemory(ctx, id)
  } else {
    await invalidate(ctx, id)
    await ctx.db.patch(id, {
      text: cleanText(change.text),
      revision: revision + 1,
      updatedAt: Date.now(),
    })
    await indexChange(ctx, id)
  }
  return { id, previousText }
}

async function requireCurrentMemory(
  ctx: MutationCtx,
  agentId: Id<'agents'>,
  { id, revision }: Exclude<MemoryChange, { kind: 'add' }>,
) {
  const record = await ctx.db.get(id)
  if (!record || record.agentId !== agentId) error('Memory not found', 404)
  if (record.revision !== revision) {
    error('Memory changed. Read the current record before editing.', 409)
  }
  return record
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
