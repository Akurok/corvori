import { validBlocks } from '@cv/core/document-steps'
import { type Block, blockId, paragraph, sameBlock } from '@cv/core/documents'
import { generateId } from '@cv/core/utils/id'
import type { Doc } from '../../_generated/dataModel'
import type { MutationCtx } from '../../_generated/server'
import { error } from '../../errors'
import type { AuthMutationCtx } from '../../functions'
import type { Review } from '../../validators/documents'
import { type PageId, requirePage, type UserId } from './access'
import { checkpoint, commit, head, load } from './content'

type Proposal = Doc<'documentProposals'>

/** Multi-paragraph suggestions store a document fragment with stable block IDs. */
function proposedBlocks(change: Proposal): Block[] {
  const node: Block = JSON.parse(change.replacement!)
  return node.type === 'doc' ? node.content! : [node]
}

export function applyChange(blocks: Block[], change: Proposal, undo = false) {
  if (undo) return reverseChange(blocks, change)
  const index = blocks.findIndex(block => blockId(block) === change.target)
  if (index < 0) return false
  const existing = blocks[index]
  if (JSON.stringify(existing) !== change.original) return false
  switch (change.action) {
    case 'replace':
      blocks.splice(index, 1, ...proposedBlocks(change))
      break
    case 'delete':
      blocks.splice(index, 1)
      break
    case 'insert':
      blocks.splice(index + 1, 0, ...proposedBlocks(change))
      break
    case 'move': {
      const destination = blocks.findIndex(block => blockId(block) === change.after)
      if (destination < 0 || destination === index) return false
      blocks.splice(index, 1)
      blocks.splice(destination + (index > destination ? 1 : 0), 0, existing)
    }
  }
  return true
}

/** Undo a group in reverse order without rolling back other writers. */
function reverseChange(blocks: Block[], change: Proposal) {
  const uid = change.action === 'insert' ? change.uid : change.target
  const index = blocks.findIndex(block => blockId(block) === uid)
  if (change.action === 'replace' || change.action === 'insert') {
    const expected = proposedBlocks(change)
    if (index < 0 || !expected.every((node, i) => sameBlock(blocks[index + i], node))) {
      return false
    }
    const original = change.action === 'replace' ? [JSON.parse(change.original)] : []
    blocks.splice(index, expected.length, ...original)
    return true
  }
  if (change.action === 'delete') {
    if (index !== -1) return false
  } else {
    if (index === -1 || JSON.stringify(blocks[index]) !== change.original) return false
    if (blockId(blocks[index - 1] ?? {}) !== change.after) return false
    blocks.splice(index, 1)
  }
  const previous = blocks.findIndex(block => blockId(block) === change.previous)
  const next = blocks.findIndex(block => blockId(block) === change.next)
  if (previous === -1 && next === -1 && (change.previous || change.next)) return false
  blocks.splice(previous !== -1 ? previous + 1 : Math.max(0, next), 0,
    JSON.parse(change.original))
  return true
}

export async function resolve(
  ctx: MutationCtx,
  documentId: PageId,
  user: UserId,
  changes: Proposal[],
  decision: Review['decision'],
) {
  const current = await head(ctx, documentId)
  const blocks = decision === 'dismiss' ? [] : await load(ctx, current.chunks)
  const undo = decision === 'undo'
  const group = generateId()
  if (undo) changes.sort((a, b) => (b.rank ?? 0) - (a.rank ?? 0))
  let changed = 0
  for (const change of changes) {
    const index = blocks.findIndex(block => blockId(block) === change.target)
    const position = {
      previous: blocks[index - 1]?.attrs?.uid,
      next: blocks[index + 1]?.attrs?.uid,
    }
    if (
      change.documentId !== documentId || change.state !== (undo ? 'accepted' : 'pending')
    ) error('Suggestion already resolved', 409)
    if (decision === 'dismiss') {
      await ctx.db.patch(change._id, { state: 'dismissed' })
    } else if (
      !undo && !await requirePage(ctx, documentId, change.author).catch(() => null)
    ) {
      await ctx.db.patch(change._id, { state: 'stale' })
    } else if (applyChange(blocks, change, undo)) {
      changed++
      await ctx.db.patch(change._id, undo
        ? { state: 'undone' }
        : { state: 'accepted', group, rank: changed, ...position })
    } else if (!undo) await ctx.db.patch(change._id, { state: 'stale' })
    else error('This passage has changed since the edit', 409)
  }
  if (changed) {
    if (!validBlocks(blocks)) error('Invalid edit', 400)
    await checkpoint(ctx, current, user, undo ? 'Before undo' : 'Before agent edit')
    await commit(ctx, current, blocks.length ? blocks : [paragraph()])
  }
  return changed
}

export async function review(ctx: AuthMutationCtx, args: Review) {
  await requirePage(ctx, args.documentId, ctx.userId)
  const changes: Proposal[] = []
  for (const id of new Set(args.ids)) {
    const row = await ctx.db.get(id)
    if (!row) error('Suggestion unavailable', 404)
    changes.push(row)
  }
  return resolve(ctx, args.documentId, ctx.userId, changes, args.decision)
}
