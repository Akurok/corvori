import { projectFolderMove } from '@cv/core/utils/folder-tree'
import { error } from '../../errors'
import type { AuthMutationCtx } from '../../functions'
import type { Move } from '../../validators/documents'
import { ancestry, members, owner, type Page, type PageId } from './access'
import { retireConversations } from './retire'

/** Keep the document conversation when the move leaves its audience unchanged. */
export async function prepareMove(
  ctx: AuthMutationCtx,
  page: Page,
  parentId: PageId | null,
) {
  const prior = await ancestry(ctx, page._id)
  const destination = parentId ? await ancestry(ctx, parentId) : []
  if (parentId && destination[0].ownerId !== ctx.userId) error('Page unavailable', 404)
  if (prior.some(row => row.archived) || destination.some(row => row.archived)) {
    error('Page archived', 409)
  }
  if (destination.some(row => row._id === page._id)) {
    error('Cannot move a page into itself', 400)
  }
  if (page.parentId === (parentId ?? undefined)) return
  const audience = await members(ctx, prior)
  const next = await members(ctx, [page, ...destination])
  if (audience.size !== next.size || [...audience].some(id => !next.has(id))) {
    await retireConversations(ctx, page)
  }
}

function project(pages: Page[], { documentId, parentId, beforeId }: Move) {
  try {
    return projectFolderMove(pages, {
      folderId: documentId,
      parentId,
      beforeFolderId: beforeId,
    })
  } catch {
    error('Cannot move the page here. Check the destination and try again.', 409)
  }
}

/** Resolve the insertion against the latest sibling order in the same mutation. */
export async function movePage(ctx: AuthMutationCtx, args: Move) {
  const page = await owner(ctx, args.documentId)
  const owned = await ctx.db.query('documents').withIndex('owner',
    q => q.eq('ownerId', ctx.userId)).collect()
  const pages = owned.filter(item => !item.archived)
  const next = project(pages, args)
  await prepareMove(ctx, page, args.parentId)
  for (const [index, row] of next.entries()) {
    const { parentId, position } = row
    if (parentId === pages[index].parentId && position === pages[index].position) continue
    await ctx.db.patch(row._id, { parentId, position })
  }
}
