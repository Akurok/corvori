import { isFolderCollapsed } from '@/lib/chat/session-folder-state'
import type { SessionTreeNode } from '@/lib/chat/session-groups'
import { api } from '@cv/convex/_generated/api'
import type { Id } from '@cv/convex/_generated/dataModel'
import { SIDEBAR_STREAM_BATCH_SIZE } from '@cv/core/sidebar-streams'
import { type RequestForQueries, useQueries } from 'convex/react'
import { useLayoutEffect, useMemo, useRef } from 'react'

import { useSetSidebarStreamingIds } from './sessions'

type StreamingBatch = {
  key: string
  sessionIds: Id<'sessions'>[]
}

export function useSidebarStreaming(
  nodes: SessionTreeNode[],
  collapsed: Record<string, boolean>,
  recentsOpen: boolean,
  enabled: boolean,
  surfacedByFolder: ReadonlyMap<string, string> = EMPTY_MAP,
) {
  const ids = useMemo(() =>
    enabled
      ? displayedSessionIds(nodes, collapsed, recentsOpen, surfacedByFolder)
      : [], [nodes, collapsed, recentsOpen, enabled, surfacedByFolder])
  useStreamingSessionIds(ids, useSetSidebarStreamingIds())
}

export function useStreamingSessionIds(
  ids: Id<'sessions'>[],
  onChange: (active: Set<string>) => void,
) {
  const { batches, queries } = useMemo(() => {
    const batches: StreamingBatch[] = []
    const queries: RequestForQueries = {}
    const size = SIDEBAR_STREAM_BATCH_SIZE
    for (let start = 0; start < ids.length; start += size) {
      const sessionIds = ids.slice(start, start + size)
      const key = sessionIds.join(',')
      batches.push({ key, sessionIds })
      queries[key] = {
        query: api.streams.activeSessionIdsForSessions,
        args: { sessionIds },
      }
    }
    return { batches, queries }
  }, [ids])

  const results = useQueries(queries)
  const lastKnown = useRef<ReadonlySet<string>>(EMPTY_SET)
  useLayoutEffect(() => {
    const active = mergeStreamingBatchResults(batches, results, lastKnown.current)
    lastKnown.current = active
    onChange(active)
  }, [batches, results, onChange])
}

/** Keeps known streaming flags while re-keyed session batches are loading. */
export function mergeStreamingBatchResults(
  batches: readonly { key: string; sessionIds: readonly string[] }[],
  results: Record<string, unknown>,
  previous: ReadonlySet<string>,
): Set<string> {
  const ids = new Set<string>()
  for (const { key, sessionIds } of batches) {
    const result = results[key]
    if (result instanceof Error) throw result
    if (result === undefined) {
      for (const id of sessionIds) {
        if (previous.has(id)) ids.add(id)
      }
      continue
    }
    for (const id of result as Id<'sessions'>[]) ids.add(id)
  }
  return ids
}

const EMPTY_SET: ReadonlySet<string> = new Set()
const EMPTY_MAP: ReadonlyMap<string, string> = new Map()

function displayedSessionIds(
  nodes: SessionTreeNode[],
  collapsed: Record<string, boolean>,
  recentsOpen: boolean,
  surfacedByFolder: ReadonlyMap<string, string>,
) {
  const ids = new Set<string>()
  function visit({ row, children }: SessionTreeNode) {
    if (row.kind === 'session') ids.add(row.id)
    if (row.kind !== 'header') return
    const open = row.key === 'recents'
      ? recentsOpen
      : !isFolderCollapsed(collapsed, row.key, row.folderAncestorIds)
    if (open) {
      children.forEach(visit)
    } else {
      const surfacedId = surfacedByFolder.get(row.key)
      if (surfacedId) ids.add(surfacedId)
    }
  }
  nodes.forEach(visit)
  return [...ids].sort() as Id<'sessions'>[]
}
