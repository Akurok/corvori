import { Collapsible } from '@/components/ui/collapsible'
import { RootSessionFoldersQuery, type SessionGroupPage, SessionGroupPreload, SessionGroupQuery, SurfacedSessionRetention } from '@/hooks/chat/sessions'
import { useSidebarStreaming } from '@/hooks/chat/sidebar-streaming'
import { surfacedSessionRow } from '@/lib/chat/active-session-branch'
import { isFolderCollapsed } from '@/lib/chat/session-folder-state'
import { type GroupRow, nestSessionRows, type SessionTreeNode } from '@/lib/chat/session-groups'
import { type ReactNode, useMemo, useState } from 'react'

import { FolderBranchContent } from './folder-branch-content'
import { RecentsSection } from './recents-section'
import { SessionPage, type SessionRowRenderer } from './session-page'

const EMPTY_SURFACED: ReadonlyMap<string, string> = new Map()

type SessionTreeProps = {
  rows: GroupRow[]
  nodes?: SessionTreeNode[]
  surfacedByFolder?: ReadonlyMap<string, string>
  collapsed: Record<string, boolean>
  renderRow: SessionRowRenderer
  search: string
  pages: Record<string, SessionGroupPage>
  dragging: boolean
  streamingEnabled?: boolean
  organizationPending?: boolean
}

/** Animates and unloads each folder's contents as one branch. */
export function SessionTree({
  rows,
  nodes: providedNodes,
  surfacedByFolder = EMPTY_SURFACED,
  collapsed,
  renderRow,
  search,
  pages,
  dragging,
  streamingEnabled = true,
  organizationPending = false,
}: SessionTreeProps) {
  const [recentsOpen, setRecentsOpen] = useState(true)
  const [preloadedKey, setPreloadedKey] = useState<string | null>(null)
  const derivedNodes = useMemo(
    () => (providedNodes ? null : nestSessionRows(rows)),
    [providedNodes, rows],
  )
  const nodes = providedNodes ?? derivedNodes!

  useSidebarStreaming(
    nodes,
    collapsed,
    recentsOpen,
    streamingEnabled,
    surfacedByFolder,
  )

  function renderBranch(
    node: SessionTreeNode,
    ancestorOpen = true,
    parentKey = 'folders',
  ): ReactNode {
    const { row, children } = node
    const open = !isFolderCollapsed(collapsed, row.key, row.folderAncestorIds)
    const branchOpen = open && ancestorOpen
    const canPreload = !open && ancestorOpen
    const requestPreload = canPreload
      ? () => setPreloadedKey(row.key)
      : undefined
    const surfaced = surfacedSessionRow(
      node,
      open,
      ancestorOpen,
      surfacedByFolder.get(row.key) ?? null,
    )
    const header = open
      ? row
      : surfaced
      ? { ...row, last: false }
      : {
        ...row,
        last: true,
        endingFolderIds: node.endingFolderIds,
      }

    const childBranches = children.filter(
      (child) => child.row.kind === 'header',
    )

    return (
      <Collapsible
        key={row.key}
        open={open}
        data-session-folder={row.key}
        data-page-entry={parentKey}
        onPointerEnter={requestPreload}
        onFocus={requestPreload}
      >
        {renderRow(header)}
        {canPreload && preloadedKey === row.key && (
          <SessionGroupPreload groupKey={row.key} />
        )}
        <FolderBranchContent
          open={open}
          disabled={dragging || !ancestorOpen}
          ready={Boolean(
            pages[row.key] && pages[row.key]?.status !== 'LoadingFirstPage',
          )}
          surfacedId={surfaced?.id}
          surfaced={surfaced
            ? (
              <>
                <SurfacedSessionRetention sessionId={surfaced.id} />
                {renderRow(surfaced)}
              </>
            )
            : undefined}
        >
          <SessionGroupQuery groupKey={row.key} />
          <SessionPage
            groupKey={row.key}
            rows={children
              .filter((child) => child.row.kind !== 'header')
              .map((child) => child.row)}
            page={pages[row.key]}
            disabled={dragging || !branchOpen}
            renderRow={renderRow}
            branchIds={childBranches.map((child) => child.row.key)}
            animate={false}
          >
            {childBranches.map((child) => renderBranch(child, branchOpen, row.key))}
          </SessionPage>
        </FolderBranchContent>
      </Collapsible>
    )
  }

  if (search.trim()) {
    return (
      <div key='search'>
        <SessionGroupQuery groupKey='search' search={search} />
        <SessionPage
          key={search}
          groupKey='search'
          rows={rows}
          page={pages.search}
          disabled={dragging}
          renderRow={renderRow}
        />
      </div>
    )
  }

  const folderPage = pages.folders
  const showFolderFooter = folderPage?.showLess
    || folderPage?.status === 'CanLoadMore'
    || folderPage?.status === 'LoadingMore'
  const recents = nodes.find((node) => node.row.key === 'recents')
  const folderBranches = nodes.filter((node) => node !== recents)

  return (
    <div key='browse'>
      <RootSessionFoldersQuery />
      <SessionPage
        groupKey='folders'
        rows={showFolderFooter ? [{ kind: 'footer', key: 'folders' }] : []}
        page={folderPage}
        disabled={dragging}
        renderRow={renderRow}
        branchIds={folderBranches.map(({ row }) => row.key)}
      >
        {folderBranches.map((node) => renderBranch(node))}
      </SessionPage>
      <RecentsSection
        open={recentsOpen}
        onOpenChange={setRecentsOpen}
        pending={organizationPending}
        disabled={dragging}
        ready={Boolean(
          pages.recents && pages.recents.status !== 'LoadingFirstPage',
        )}
      >
        <SessionPage
          groupKey='recents'
          rows={recents?.children.map((node) => node.row) ?? []}
          page={pages.recents}
          disabled={dragging || !recentsOpen}
          renderRow={renderRow}
          animate={false}
        />
      </RecentsSection>
    </div>
  )
}
