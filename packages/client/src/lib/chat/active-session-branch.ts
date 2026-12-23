import type { SessionListItem } from '@/lib/chat'
import type { FolderView } from '@cv/convex/model/session/types'

import type { SessionDrop } from './session-drops'
import { isFolderCollapsed } from './session-folder-state'
import type { GroupRow, SessionTreeNode } from './session-groups'

export type FolderTrailEntry = {
  id: string
  pinned?: boolean
}

export type ActiveSidebarSession = {
  item: SessionListItem
  folderTrail: FolderTrailEntry[]
}

export type SidebarSessionState = ActiveSidebarSession | null | undefined

export type FolderSurfacedMap = Record<string, string>

export type FolderSurfacedDismissedMap = Record<string, string | false>

const EMPTY_DISMISSED: FolderSurfacedDismissedMap = {}

/** Projects pending optimistic session drops onto the active sidebar session. */
export function projectActiveSessionDrop(
  active: ActiveSidebarSession | null,
  drops: SessionDrop[],
  folders: FolderView[],
): ActiveSidebarSession | null {
  if (!active || !drops.length) return active
  const drop = drops.find((entry) => entry.item._id === active.item._id)
  if (!drop) return active

  const item: SessionListItem = {
    ...active.item,
    pinned: drop.item.pinned,
    folderId: drop.item.folderId,
    folderName: drop.item.folderName,
    folderPath: drop.item.folderPath,
    folderIcon: drop.item.folderIcon,
  }

  if (drop.target === 'pinned') return { item, folderTrail: active.folderTrail }
  if (!drop.item.folderId) return { item, folderTrail: [] }

  const byId = new Map<string, FolderView>(
    folders.map((folder) => [folder._id, folder]),
  )
  const target = byId.get(drop.item.folderId)
  if (!target) {
    return { item, folderTrail: [{ id: drop.item.folderId }] }
  }

  return {
    item,
    folderTrail: [...target.ancestorIds, target._id].map((id) => ({
      id,
      pinned: byId.get(id)?.pinned || undefined,
    })),
  }
}

/** Resolves the visual sidebar branch keys containing the active session. */
export function activeSessionAncestors(
  active: ActiveSidebarSession | null,
  folders: FolderView[],
  showHidden: boolean,
): string[] {
  if (!active) return []
  if (active.item.hidden && !showHidden) return []
  if (active.item.pinned) return ['pinned']
  if (!active.folderTrail.length) return []

  const byId = new Map<string, FolderView>(
    folders.map((folder) => [folder._id, folder]),
  )
  const trail = resolveLiveTrail(active.folderTrail, byId)

  let lastPinned = -1
  for (let index = 0; index < trail.length; index++) {
    if (trail[index]!.pinned) lastPinned = index
  }

  if (lastPinned >= 0) {
    return ['pinned', ...trail.slice(lastPinned).map((entry) => entry.id)]
  }
  return trail.map((entry) => entry.id)
}

/** Builds the surfaced session row for a collapsed visible branch. */
export function surfacedSessionRow(
  node: SessionTreeNode,
  open: boolean,
  ancestorOpen: boolean,
  sessionId: string | null,
): Extract<GroupRow, { kind: 'session' }> | null {
  if (open || !ancestorOpen || !sessionId) return null
  return {
    kind: 'session',
    key: node.row.key,
    id: sessionId,
    depth: node.row.depth ?? 0,
    ancestorIds: node.row.ancestorIds,
    folderAncestorIds: node.row.folderAncestorIds,
    last: true,
    endingFolderIds: node.endingFolderIds,
  }
}

/** Builds the surfaced active session row for a collapsed visible branch. */
export function surfacedActiveRow(
  node: SessionTreeNode,
  open: boolean,
  ancestorOpen: boolean,
  activeId: string | null,
  ancestors: ReadonlySet<string>,
): Extract<GroupRow, { kind: 'session' }> | null {
  if (!activeId || !ancestors.has(node.row.key)) return null
  return surfacedSessionRow(node, open, ancestorOpen, activeId)
}

type ResolveSurfacedInput = {
  nodes: SessionTreeNode[]
  collapsed: Record<string, boolean>
  activeSessionId: string | null
  activeAncestors: ReadonlySet<string>
  folderSurfaced: FolderSurfacedMap
  folderSurfacedDismissed?: FolderSurfacedDismissedMap
  sidebarSessions: ReadonlyMap<string, SidebarSessionState>
  folders: FolderView[]
  showHidden: boolean
}

/** Checks whether explicit collapse-all suppressed surfacing the active session. */
export function isSurfacedDismissed(
  dismissed: FolderSurfacedDismissedMap,
  id: string,
  ancestorIds: string[] = [],
  activeSessionId: string | null = null,
): boolean {
  if (!activeSessionId) return false
  return resolvedSurfacedDismissal(dismissed, id, ancestorIds) === activeSessionId
}

/** Resolves surfaced session IDs for every visible collapsed folder branch. */
export function collectSurfacedByFolder(input: ResolveSurfacedInput): {
  surfaced: Map<string, string>
  activeSurfaced: Map<string, string>
} {
  const surfaced = new Map<string, string>()
  const activeSurfaced = new Map<string, string>()
  const dismissed = input.folderSurfacedDismissed ?? EMPTY_DISMISSED

  function visit(node: SessionTreeNode) {
    const { row, children } = node
    if (row.kind !== 'header' || row.key === 'recents') return
    const open = !isFolderCollapsed(
      input.collapsed,
      row.key,
      row.folderAncestorIds,
    )
    if (open) {
      children.forEach(visit)
      return
    }
    if (
      input.activeSessionId
      && input.activeAncestors.has(row.key)
      && !isSurfacedDismissed(
        dismissed,
        row.key,
        row.folderAncestorIds,
        input.activeSessionId,
      )
    ) {
      surfaced.set(row.key, input.activeSessionId)
      activeSurfaced.set(row.key, input.activeSessionId)
      return
    }
    const remembered = input.folderSurfaced[row.key]
    if (!remembered) return
    const entry = input.sidebarSessions.get(remembered)
    if (!entry) return
    const ancestors = activeSessionAncestors(
      entry,
      input.folders,
      input.showHidden,
    )
    if (ancestors.includes(row.key)) surfaced.set(row.key, remembered)
  }

  input.nodes.forEach(visit)
  return { surfaced, activeSurfaced }
}

/** Updates persisted semi-collapsed rows and prunes deleted, hidden, or moved entries. */
export function reconcileFolderSurfaced(
  current: FolderSurfacedMap,
  activeSurfaced: ReadonlyMap<string, string>,
  sidebarSessions: ReadonlyMap<string, SidebarSessionState>,
  pendingSessionIds: ReadonlySet<string>,
  folders: FolderView[],
  showHidden: boolean,
): FolderSurfacedMap | null {
  const next: FolderSurfacedMap = { ...current }
  for (const [folderKey, sessionId] of activeSurfaced) {
    next[folderKey] = sessionId
  }
  for (const [folderKey, sessionId] of Object.entries(next)) {
    if (activeSurfaced.get(folderKey) === sessionId) continue
    if (pendingSessionIds.has(sessionId)) continue
    if (!sidebarSessions.has(sessionId)) continue
    const entry = sidebarSessions.get(sessionId)
    if (entry === undefined) continue
    const valid = Boolean(entry)
      && activeSessionAncestors(entry, folders, showHidden).includes(folderKey)
    if (!valid) delete next[folderKey]
  }
  return recordsEqual(current, next) ? null : next
}

/** Clears remembered surfaced rows for folders that are now expanded. */
export function pruneOpenedFolderSurfaced(
  current: FolderSurfacedMap,
  collapsed: Record<string, boolean>,
  folders: FolderView[],
): FolderSurfacedMap {
  const entries = Object.entries(current)
  if (!entries.length) return current
  const byId = new Map<string, FolderView>(
    folders.map((folder) => [folder._id, folder]),
  )
  let changed = false
  const next: FolderSurfacedMap = {}
  for (const [folderKey, sessionId] of entries) {
    const isCollapsed = isFolderCollapsed(
      collapsed,
      folderKey,
      byId.get(folderKey)?.ancestorIds,
    )
    if (isCollapsed) next[folderKey] = sessionId
    else changed = true
  }
  return changed ? next : current
}

/** Records explicit collapse-all dismissal so the active session stays hidden. */
export function dismissFolderSurfaced(
  current: FolderSurfacedDismissedMap,
  folder: FolderView | undefined,
  folders: FolderView[],
  activeSessionId: string | null,
): FolderSurfacedDismissedMap {
  if (!folder) {
    const next: FolderSurfacedDismissedMap = activeSessionId
      ? { '*': activeSessionId }
      : {}
    return recordsEqual(current, next) ? current : next
  }
  const next: FolderSurfacedDismissedMap = { ...current }
  delete next[folder._id]
  delete next[`branch:${folder._id}`]
  for (const entry of folders) {
    if (entry.ancestorIds.includes(folder._id)) {
      delete next[entry._id]
      delete next[`branch:${entry._id}`]
    }
  }
  if (activeSessionId) {
    next[folder._id] = activeSessionId
    next[`branch:${folder._id}`] = activeSessionId
  }
  return recordsEqual(current, next) ? current : next
}

/** Clears collapse-all dismissals for folders that are now expanded. */
export function pruneOpenedFolderDismissed(
  current: FolderSurfacedDismissedMap,
  collapsed: Record<string, boolean>,
  folders: FolderView[],
): FolderSurfacedDismissedMap {
  if (!Object.keys(current).length) return current
  const next: FolderSurfacedDismissedMap = { ...current }
  const candidates: Array<{ id: string; ancestorIds?: string[] }> = [
    { id: 'pinned' },
    ...folders.map((folder) => ({
      id: folder._id,
      ancestorIds: folder.ancestorIds,
    })),
  ]
  for (const { id, ancestorIds } of candidates) {
    if (isFolderCollapsed(collapsed, id, ancestorIds)) continue
    if (typeof resolvedSurfacedDismissal(next, id, ancestorIds) !== 'string') {
      continue
    }
    delete next[id]
    if (typeof resolvedSurfacedDismissal(next, id, ancestorIds) === 'string') {
      next[id] = false
    }
  }
  const normalized = hasActiveDismissal(next) ? next : {}
  return recordsEqual(current, normalized) ? current : normalized
}

/** Clears stale collapse-all dismissals once the user switches away from that session. */
export function reconcileFolderDismissed(
  current: FolderSurfacedDismissedMap,
  activeId: string | null,
): FolderSurfacedDismissedMap | null {
  if (!Object.keys(current).length) return null
  const next: FolderSurfacedDismissedMap = {}
  for (const [key, value] of Object.entries(current)) {
    if (value === false || (activeId && value === activeId)) {
      next[key] = value
    }
  }
  const normalized = hasActiveDismissal(next) ? next : {}
  return recordsEqual(current, normalized) ? null : normalized
}

function resolvedSurfacedDismissal(
  dismissed: FolderSurfacedDismissedMap,
  id: string,
  ancestorIds: string[] = [],
): string | false | undefined {
  const keys = new Set([
    '*',
    id,
    ...ancestorIds.map((ancestor) => `branch:${ancestor}`),
  ])
  let matched: string | false | undefined
  for (const [key, value] of Object.entries(dismissed)) {
    if (keys.has(key)) matched = value
  }
  return matched
}

function hasActiveDismissal(dismissed: FolderSurfacedDismissedMap): boolean {
  return Object.values(dismissed).some((value) => typeof value === 'string')
}

function recordsEqual<T extends Record<string, unknown>>(a: T, b: T): boolean {
  const keysA = Object.keys(a)
  const keysB = Object.keys(b)
  if (keysA.length !== keysB.length) return false
  return keysA.every((key, index) => key === keysB[index] && a[key] === b[key])
}

/** Merges live optimistic folder moves and pin changes into a server trail. */
function resolveLiveTrail(
  serverTrail: FolderTrailEntry[],
  byId: Map<string, FolderView>,
): FolderTrailEntry[] {
  const serverPinned = new Map(
    serverTrail.map((entry) => [entry.id, entry.pinned]),
  )
  let deepestLoaded = -1
  for (let index = serverTrail.length - 1; index >= 0; index--) {
    if (byId.has(serverTrail[index]!.id)) {
      deepestLoaded = index
      break
    }
  }
  if (deepestLoaded < 0) return serverTrail

  const anchor = byId.get(serverTrail[deepestLoaded]!.id)!
  const ids = [
    ...anchor.ancestorIds,
    anchor._id,
    ...serverTrail.slice(deepestLoaded + 1).map((entry) => entry.id),
  ]

  return ids.map((id) => ({
    id,
    pinned: byId.get(id)?.pinned ?? serverPinned.get(id),
  }))
}
