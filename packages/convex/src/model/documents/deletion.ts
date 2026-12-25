import { internal } from '../../_generated/api'
import type { MutationCtx } from '../../_generated/server'
import { error } from '../../errors'
import type { AuthMutationCtx } from '../../functions'
import { removeDocumentSession } from '../session/sessionTeardown'
import { children, owner, type PageId } from './access'
import { release } from './retention'

/** Remove the entire branch and its access grants in a single transaction. */
export async function deletePermanently(ctx: AuthMutationCtx, documentId: PageId) {
  const page = await owner(ctx, documentId)
  if (!page.archived) error('Archive the page before deleting it', 409)
  const branch = [page]
  for (const row of branch) {
    if (row.ownerId !== ctx.userId) error('Page unavailable', 404)
    branch.push(...await children(ctx, row._id))
  }
  for (const { _id } of branch) {
    const grants = await ctx.db.query('documentGrants').withIndex('page',
      q => q.eq('documentId', _id)).collect()
    for (const grant of grants) await ctx.db.delete(grant._id)
    await ctx.db.delete(_id)
    await schedule(ctx, _id)
  }
  return branch.map(row => row._id)
}

function schedule(ctx: MutationCtx, documentId: PageId) {
  return ctx.scheduler.runAfter(0, internal.documents._cleanup, { documentId })
}

const metadata = [
  'documentInvites',
  'documentWritingSettings',
  'documentPresence',
  'documentCreations',
  'documentProposals',
  'documentCompletions',
] as const

async function removeAssets(ctx: MutationCtx, id: PageId) {
  const assets = await ctx.db.query('documentAssets')
    .withIndex('page', q => q.eq('documentId', id)).take(32)
  for (const asset of assets) {
    await ctx.db.delete(asset._id)
    const shared = await ctx.db.query('documentAssets')
      .withIndex('storage', q => q.eq('storageId', asset.storageId)).first()
    if (!shared && await ctx.db.system.get('_storage', asset.storageId)) {
      await ctx.storage.delete(asset.storageId)
    }
  }
  return assets.length === 32
}

/** Limit each follow-up mutation to a small batch of stored revisions or one chat. */
async function cleanupBatch(ctx: MutationCtx, id: PageId) {
  for (const table of metadata) {
    const rows = await ctx.db.query(table)
      .withIndex('page', q => q.eq('documentId', id)).take(4)
    for (const row of rows) await ctx.db.delete(row._id)
    if (rows.length === 4) return true
  }
  if (await removeAssets(ctx, id)) return true
  for (const table of ['documentStages', 'documentHistory', 'documentHeads'] as const) {
    const snapshot = await ctx.db.query(table)
      .withIndex('page', q => q.eq('documentId', id)).first()
    if (!snapshot) continue
    const remaining = snapshot.chunks.slice(32)
    await release(ctx, snapshot.chunks.slice(0, 32))
    if (remaining.length) await ctx.db.patch(snapshot._id, { chunks: remaining })
    else await ctx.db.delete(snapshot._id)
    return true
  }
  return removeDocumentSession(ctx, id)
}

export async function cleanup(ctx: MutationCtx, documentId: PageId): Promise<void> {
  if (await ctx.db.get(documentId)) return
  if (await cleanupBatch(ctx, documentId)) await schedule(ctx, documentId)
}
