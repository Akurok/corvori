import type { TreePlacement } from '@/components/ui/tree-drop-targets'
import type { Move } from '@cv/convex/validators/documents'
import { comparePosition } from '@cv/core/utils/folder-tree'
import type { Page, PageId } from './types'

export type DropTarget = { pageId: PageId; placement: TreePlacement } | { root: true }

export function matchesPage(page: Page, search: string) {
  return [page.title, page.label, page.preview].some(value =>
    value?.toLowerCase().includes(search)
  )
}

export function pageTree(pages: Page[]) {
  const byId = new Map<PageId, Page>()
  const groups = new Map<PageId | undefined, Page[]>()
  for (const page of pages) {
    if (page.archived) continue
    byId.set(page._id, page)
    const group = groups.get(page.parentId) ?? []
    group.push(page)
    groups.set(page.parentId, group)
  }

  // Shared roots are visible for navigation but outside the owner's ordering.
  for (const group of groups.values()) {
    group.sort((a, b) => Number(b.owned) - Number(a.owned) || comparePosition(a, b))
  }
  return { byId, groups }
}

export type PageTreeModel = ReturnType<typeof pageTree>

/** Include each matching page's path without changing the saved expansion state. */
export function matchingPaths(tree: PageTreeModel, query: string) {
  const search = query.trim().toLowerCase()
  if (!search) return
  const visible = new Set<PageId>()
  for (const page of tree.byId.values()) {
    if (!matchesPage(page, search)) continue
    let row: Page | undefined = page
    while (row && !visible.has(row._id)) {
      visible.add(row._id)
      row = row.parentId && tree.byId.get(row.parentId)
    }
  }
  return visible
}

function destination(tree: PageTreeModel, id: PageId, target: DropTarget) {
  if ('root' in target) return { parentId: null }
  const page = tree.byId.get(target.pageId)
  if (!page?.owned || page._id === id) return
  if (target.placement === 'inside') return { parentId: page._id }
  const siblings = tree.groups.get(page.parentId)!.filter(row => row._id !== id)
  const index = siblings.indexOf(page) + Number(target.placement === 'after')
  const before = siblings[index]
  return {
    parentId: page.parentId ?? null,
    beforeId: before?.owned ? before._id : undefined,
  }
}

/** Resolve edges against the full sibling order, even while filtering the tree. */
export function pageDrop(
  tree: PageTreeModel,
  id: PageId,
  target: DropTarget,
): Move | undefined {
  const page = tree.byId.get(id)
  if (!page?.owned) return
  const next = destination(tree, id, target)
  if (!next) return
  let parent = next.parentId
  while (parent) {
    if (parent === id) return
    parent = tree.byId.get(parent)?.parentId ?? null
  }
  if (next.parentId === (page.parentId ?? null)) {
    const siblings = tree.groups.get(page.parentId)!
    const after = siblings[siblings.indexOf(page) + 1]
    if (next.beforeId === (after?.owned ? after._id : undefined)) return
  }
  return { documentId: id, ...next }
}

export function keyboardTarget(
  tree: PageTreeModel,
  page: Page,
  key: string,
): DropTarget | undefined {
  const siblings = tree.groups.get(page.parentId)!
  const index = siblings.indexOf(page)
  const previous = siblings[index - 1]
  const next = siblings[index + 1]
  if (key === 'ArrowUp' && previous) return { pageId: previous._id, placement: 'before' }
  if (key === 'ArrowDown' && next) return { pageId: next._id, placement: 'after' }
  if (key === 'ArrowRight' && previous) {
    return { pageId: previous._id, placement: 'inside' }
  }
  if (key === 'ArrowLeft' && page.parentId) {
    return { pageId: page.parentId, placement: 'after' }
  }
}
