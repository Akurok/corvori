import type { FolderMenuActions } from '@/components/chat/sessions/folder-menu'
import { useAccountId, useOptionalAccountId } from '@/hooks/account-scope'
import { useFolderMoves } from '@/hooks/chat/folder-moves'
import { useFolderPins } from '@/hooks/chat/folder-pins'
import { useActiveSessionId } from '@/hooks/chat/session'
import { dismissFolderSurfaced, type FolderSurfacedDismissedMap, type FolderSurfacedMap, pruneOpenedFolderDismissed, pruneOpenedFolderSurfaced } from '@/lib/chat/active-session-branch'
import { isFolderCollapsed, setFolderCollapsed } from '@/lib/chat/session-folder-state'
import { type UiSettings, uiSettingsStore } from '@/lib/ui-settings'
import type { FolderView } from '@cv/convex/model/session/types'
import { useCallback, useMemo, useState, useSyncExternalStore } from 'react'

type FolderHeaderActions = FolderMenuActions & {
  toggle: () => void
  onCollapseAll: () => void
}

type FolderCollapse = Record<string, boolean>

const EMPTY_COLLAPSE: FolderCollapse = {}
const EMPTY_SURFACED: FolderSurfacedMap = {}
const EMPTY_DISMISSED: FolderSurfacedDismissedMap = {}
const NOOP_SUBSCRIBE = () => () => {}

/** Subscribes to persisted semi-collapsed surfaced session IDs per folder. */
export function useFolderSurfaced() {
  const accountId = useOptionalAccountId()
  const store = accountId ? uiSettingsStore(accountId) : null
  const surfaced = useSyncExternalStore(
    store ? store.subscribe : NOOP_SUBSCRIBE,
    () => store?.get().folderSurfaced ?? EMPTY_SURFACED,
  )
  const setSurfaced = useCallback(
    (next: FolderSurfacedMap) => {
      store?.set({ folderSurfaced: next })
    },
    [store],
  )
  return [surfaced, setSurfaced] as const
}

/** Subscribes to explicit collapse-all dismissals that suppress active surfacing. */
export function useFolderSurfacedDismissed() {
  const accountId = useOptionalAccountId()
  const store = accountId ? uiSettingsStore(accountId) : null
  const dismissed = useSyncExternalStore(
    store ? store.subscribe : NOOP_SUBSCRIBE,
    () => store?.get().folderSurfacedDismissed ?? EMPTY_DISMISSED,
  )
  const setDismissed = useCallback(
    (next: FolderSurfacedDismissedMap) => {
      store?.set({ folderSurfacedDismissed: next })
    },
    [store],
  )
  return [dismissed, setDismissed] as const
}

/** Keeps folder controls stable while session pages and expansion state change. */
export function useFolderControls(serverFolders: FolderView[]) {
  const store = uiSettingsStore(useAccountId())
  const activeId = useActiveSessionId()

  const collapsed = useSyncExternalStore(
    store.subscribe,
    () => store.get().folderCollapse ?? EMPTY_COLLAPSE,
  )

  const setCollapsed = useCallback(
    (
      update: (current: FolderCollapse) => FolderCollapse,
      knownFolders: FolderView[] = serverFolders,
    ) => {
      store.update(
        ({
          folderCollapse = EMPTY_COLLAPSE,
          folderSurfaced = EMPTY_SURFACED,
          folderSurfacedDismissed = EMPTY_DISMISSED,
        }) => {
          const nextCollapse = update(folderCollapse)
          const nextSurfaced = pruneOpenedFolderSurfaced(
            folderSurfaced,
            nextCollapse,
            knownFolders,
          )
          const nextDismissed = pruneOpenedFolderDismissed(
            folderSurfacedDismissed,
            nextCollapse,
            knownFolders,
          )
          return {
            folderCollapse: nextCollapse,
            ...(nextSurfaced !== folderSurfaced
              ? { folderSurfaced: nextSurfaced }
              : {}),
            ...(nextDismissed !== folderSurfacedDismissed
              ? { folderSurfacedDismissed: nextDismissed }
              : {}),
          }
        },
      )
    },
    [serverFolders, store],
  )

  const [editing, setEditing] = useState<FolderView | 'new' | null>(null)
  const [newParent, setNewParent] = useState<FolderView | undefined>(undefined)
  const [deleting, setDeleting] = useState<FolderView | null>(null)

  const expandParent = useCallback(
    (parentId: string | null) => {
      if (!parentId) return
      const parent = serverFolders.find((folder) => folder._id === parentId)
      setCollapsed((current) => {
        const next = { ...current }
        for (const id of [...(parent?.ancestorIds ?? []), parentId]) {
          delete next[id]
          next[id] = false
        }
        return next
      })
    },
    [serverFolders, setCollapsed],
  )

  const organizing = useFolderMoves(serverFolders, expandParent)
  const folderPins = useFolderPins()
  const { folders, request } = organizing
  const { setPinned } = folderPins

  const toggle = useCallback(
    (key: string) => {
      const folder = folders.find((entry) => entry._id === key)
      setCollapsed(
        (current) =>
          setFolderCollapsed(
            current,
            key,
            !isFolderCollapsed(current, key, folder?.ancestorIds),
          ),
        folders,
      )
    },
    [folders, setCollapsed],
  )

  const collapseAll = useCallback(
    (folder?: FolderView) => {
      store.update((settings) =>
        buildCollapseAllUpdate(settings, folder, folders, activeId)
      )
    },
    [activeId, folders, store],
  )

  const order = useCallback(
    (folder: FolderView, direction: -1 | 1) => {
      request({
        folderId: folder._id,
        parentId: folder.parentId ?? null,
        direction,
      })
    },
    [request],
  )

  const headers = useMemo(() => {
    const actions = new Map<string, FolderHeaderActions>()
    for (const folder of [undefined, ...folders]) {
      const key = folder?._id ?? 'pinned'
      actions.set(key, {
        toggle: () => toggle(key),
        onCollapseAll: () => collapseAll(folder),
        edit: () => folder && setEditing(folder),
        remove: () => folder && setDeleting(folder),
        reorder: (direction) => folder && order(folder, direction),
        pin: () => {
          if (folder) void setPinned(folder._id, !folder.pinned)
        },
        createChild: () => {
          setNewParent(folder)
          setEditing('new')
        },
        move: () => {
          if (!folder) return
          request(
            { folderId: folder._id, parentId: folder.parentId ?? null },
            true,
          )
        },
      })
    }
    return actions
  }, [folders, toggle, collapseAll, order, request, setPinned])

  function createFolder() {
    setNewParent(undefined)
    setEditing('new')
  }

  const hasExpandedFolders = !isFolderCollapsed(collapsed, 'pinned')
    || folders.some(
      (folder) => !isFolderCollapsed(collapsed, folder._id, folder.ancestorIds),
    )

  return {
    folders,
    collapsed,
    setCollapsed,
    headers,
    collapseAll,
    hasExpandedFolders,
    organizing,
    folderPins,
    pending: organizing.pending || folderPins.pending,
    editing,
    setEditing,
    newParent,
    deleting,
    setDeleting,
    createFolder,
  }
}

/** Builds the atomic UI-settings patch for collapsing all folders or a single subtree. */
function buildCollapseAllUpdate(
  settings: UiSettings,
  folder: FolderView | undefined,
  folders: FolderView[],
  activeId: string | null,
): Partial<UiSettings> {
  const folderCollapse = settings.folderCollapse ?? EMPTY_COLLAPSE
  const folderSurfaced = settings.folderSurfaced ?? EMPTY_SURFACED
  const folderSurfacedDismissed = settings.folderSurfacedDismissed ?? EMPTY_DISMISSED
  const nextDismissed = dismissFolderSurfaced(
    folderSurfacedDismissed,
    folder,
    folders,
    activeId,
  )
  const dismissedPatch = nextDismissed !== folderSurfacedDismissed
    ? { folderSurfacedDismissed: nextDismissed }
    : {}

  if (!folder) {
    return {
      folderCollapse: { '*': true },
      ...(Object.keys(folderSurfaced).length ? { folderSurfaced: {} } : {}),
      ...dismissedPatch,
    }
  }

  const own = setFolderCollapsed(folderCollapse, folder._id, true)
  const nextCollapse = setFolderCollapsed(own, `branch:${folder._id}`, true)
  const nextSurfaced = { ...folderSurfaced }
  let surfacedChanged = folder._id in nextSurfaced
  if (surfacedChanged) delete nextSurfaced[folder._id]
  for (const entry of folders) {
    if (!entry.ancestorIds.includes(folder._id)) continue
    delete nextCollapse[entry._id]
    delete nextCollapse[`branch:${entry._id}`]
    if (entry._id in nextSurfaced) {
      delete nextSurfaced[entry._id]
      surfacedChanged = true
    }
  }
  return {
    folderCollapse: nextCollapse,
    ...(surfacedChanged ? { folderSurfaced: nextSurfaced } : {}),
    ...dismissedPatch,
  }
}
