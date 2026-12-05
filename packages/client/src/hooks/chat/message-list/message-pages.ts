import type { MessageStore, MessageWindowMetadata, WindowControls } from '@/lib/chat/message-store'
import { hasVisiblePageContent, isBeyondBoundary, loadedBoundary, type PageBoundary, type PageDirection } from '@/lib/chat/page-content'
import type { MessageRow } from '@/lib/chat/rows'
import { workExpansion } from '@/lib/chat/work-state'
import type { ScrollCoordinator } from '@/lib/scroll-coordinator'
import { scrollDebug } from '@/lib/scroll-debug'
import { useCallback, useEffect, useRef, useState } from 'react'

export type MessagePagesOptions = {
  sessionId: string | undefined
  rows: readonly MessageRow[]
  store: MessageStore
  meta: MessageWindowMetadata
  extendOlder: WindowControls['extendOlder']
  extendNewer: WindowControls['extendNewer']
  coordinator: ScrollCoordinator
  onStart: (direction: PageDirection) => void
  onCancel: () => void
}

type PendingPages = {
  sessionId: string | undefined
  direction: PageDirection
  edge: PageBoundary
  revision: number
  navigation: number
  versions: Map<string, number>
  isCurrent: () => boolean
}

function loadedVersions(store: MessageStore) {
  return new Map(
    [...store.getMessageMetaMap()].map(([id, record]) => [
      id,
      record.selectedVersion,
    ]),
  )
}

function versionsChanged(pending: PendingPages, store: MessageStore) {
  return [...pending.versions].some(([id, version]) => {
    const record = store.getMessageMetadata(id)
    return record !== undefined && record.selectedVersion !== version
  })
}

/** Continues bounded requests until newly loaded body content is exposed. */
export function useMessagePages({
  sessionId,
  rows,
  store,
  meta,
  extendOlder,
  extendNewer,
  coordinator,
  onStart,
  onCancel,
}: MessagePagesOptions) {
  const pending = useRef<PendingPages | null>(null)
  const [direction, setDirection] = useState<PageDirection | null>(null)

  const finish = useCallback(() => {
    scrollDebug('pagination.done', () => ({
      direction: pending.current?.direction,
      edge: pending.current?.edge,
    }))
    pending.current = null
    setDirection(null)
  }, [])
  const cancel = useCallback(() => {
    if (!pending.current) return
    onCancel()
    finish()
  }, [finish, onCancel])

  const extend = useCallback((direction: PageDirection) => {
    return direction === 'older'
      ? meta.canLoadOlder && extendOlder()
      : meta.canLoadNewer && extendNewer()
  }, [meta.canLoadOlder, meta.canLoadNewer, extendOlder, extendNewer])

  const load = useCallback((direction: PageDirection) => {
    if (pending.current || meta.isLoadingOlder || meta.isLoadingNewer) {
      return false
    }
    const edge = loadedBoundary(store.getMessageMetaMap(), direction)
    if (!edge || !extend(direction)) return false
    onStart(direction)
    pending.current = {
      sessionId,
      direction,
      edge,
      revision: meta.pageRevision,
      navigation: meta.navigationRevision,
      versions: loadedVersions(store),
      isCurrent: coordinator.checkpoint(),
    }
    scrollDebug('pagination.start', () => ({ direction, edge }))
    setDirection(direction)
    return true
  }, [meta, store, sessionId, coordinator, extend, onStart])

  useEffect(() => {
    const request = pending.current
    if (!request) return
    const navigated = request.sessionId !== sessionId
      || request.navigation !== meta.navigationRevision
    if (navigated || !request.isCurrent() || versionsChanged(request, store)) {
      scrollDebug('pagination.cancel', () => ({
        navigated,
        current: request.isCurrent(),
        versionsChanged: versionsChanged(request, store),
        revision: meta.pageRevision,
      }))
      cancel()
    }
  }, [rows, store, meta, sessionId, cancel])

  useEffect(() => {
    const request = pending.current
    if (!request) return
    if (meta.isLoadingOlder || meta.isLoadingNewer) return
    if (meta.pageRevision === request.revision) return
    const { direction, edge } = request
    const visible = hasVisiblePageContent(
      rows,
      edge,
      direction,
      store,
      workExpansion.getSnapshot(),
    )
    scrollDebug('pagination.page', () => ({
      direction,
      edge,
      visible,
      revision: meta.pageRevision,
    }))
    if (visible) {
      finish()
      return
    }
    const next = loadedBoundary(store.getMessageMetaMap(), direction)
    if (
      !next || !isBeyondBoundary(next, edge, direction) || !extend(direction)
    ) {
      finish()
      return
    }
    request.edge = next
    request.revision = meta.pageRevision
    request.versions = loadedVersions(store)
  }, [rows, store, meta, extend, finish])

  useEffect(() => {
    if (!direction) return
    const interrupt = (event: Event) => {
      const target = event.target
      if (target instanceof Element && target.closest('[data-load-page]')) {
        return
      }
      coordinator.interrupt()
      cancel()
    }
    const events = ['wheel', 'touchstart', 'pointerdown', 'keydown'] as const
    for (const event of events) window.addEventListener(event, interrupt, true)
    return () => {
      for (const event of events) {
        window.removeEventListener(event, interrupt, true)
      }
    }
  }, [direction, coordinator, cancel])

  useEffect(
    () => () => {
      pending.current = null
    },
    [],
  )

  return { load, direction }
}
