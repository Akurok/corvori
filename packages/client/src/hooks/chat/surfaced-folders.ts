import { useFolderSurfaced, useFolderSurfacedDismissed } from '@/hooks/chat/folder-controls'
import { useActiveSessionId } from '@/hooks/chat/session'
import { useSessionShowHidden } from '@/hooks/chat/sessions'
import { activeSessionAncestors, type ActiveSidebarSession, collectSurfacedByFolder, reconcileFolderDismissed, reconcileFolderSurfaced, type SidebarSessionState } from '@/lib/chat/active-session-branch'
import type { SessionTreeNode } from '@/lib/chat/session-groups'
import type { FolderView } from '@cv/convex/model/session/types'
import { useEffect, useMemo } from 'react'

type SurfacedFoldersInput = {
  nodes: SessionTreeNode[]
  collapsed: Record<string, boolean>
  search: string
  folders: FolderView[]
  activeSession: ActiveSidebarSession | null
  sidebarSessions: ReadonlyMap<string, SidebarSessionState>
  pendingSessionIds: ReadonlySet<string>
}

/** Resolves and persists surfaced session rows for semi-collapsed folders. */
export function useSurfacedFolders({
  nodes,
  collapsed,
  search,
  folders,
  activeSession,
  sidebarSessions,
  pendingSessionIds,
}: SurfacedFoldersInput) {
  const { showHidden } = useSessionShowHidden()
  const activeId = useActiveSessionId()
  const [folderSurfaced, setFolderSurfaced] = useFolderSurfaced()
  const [folderSurfacedDismissed, setFolderSurfacedDismissed] =
    useFolderSurfacedDismissed()

  const activeAncestors = useMemo(
    () => new Set(activeSessionAncestors(activeSession, folders, showHidden)),
    [activeSession, folders, showHidden],
  )
  const activeSessionId = activeAncestors.size > 0
    ? (activeSession?.item._id ?? null)
    : null

  const { surfaced, activeSurfaced } = useMemo(
    () =>
      collectSurfacedByFolder({
        nodes,
        collapsed,
        activeSessionId,
        activeAncestors,
        folderSurfaced,
        folderSurfacedDismissed,
        sidebarSessions,
        folders,
        showHidden,
      }),
    [
      nodes,
      collapsed,
      activeSessionId,
      activeAncestors,
      folderSurfaced,
      folderSurfacedDismissed,
      sidebarSessions,
      folders,
      showHidden,
    ],
  )

  useEffect(() => {
    if (search.trim()) return
    const nextSurfaced = reconcileFolderSurfaced(
      folderSurfaced,
      activeSurfaced,
      sidebarSessions,
      pendingSessionIds,
      folders,
      showHidden,
    )
    if (nextSurfaced) setFolderSurfaced(nextSurfaced)
    const nextDismissed = reconcileFolderDismissed(
      folderSurfacedDismissed,
      activeId,
    )
    if (nextDismissed) setFolderSurfacedDismissed(nextDismissed)
  }, [
    search,
    folderSurfaced,
    folderSurfacedDismissed,
    activeSurfaced,
    activeId,
    sidebarSessions,
    pendingSessionIds,
    folders,
    showHidden,
    setFolderSurfaced,
    setFolderSurfacedDismissed,
  ])

  return surfaced
}
