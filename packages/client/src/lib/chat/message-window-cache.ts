import type { Id } from '@cv/convex/_generated/dataModel'
import type { ConvexReactClient } from 'convex/react'

import { rangeRequest, type WindowPage, type WindowRange, type WindowResult } from './message-window-pages'

const MAX_REMEMBERED_SESSIONS = 24

const rememberedByClient = new WeakMap<ConvexReactClient, Map<string, WindowRange[]>>()

function getClientMap(convex: ConvexReactClient): Map<string, WindowRange[]> {
  let map = rememberedByClient.get(convex)
  if (!map) {
    map = new Map()
    rememberedByClient.set(convex, map)
  }
  return map
}

function sessionKey(
  accountId: string | null | undefined,
  sessionId: Id<'sessions'>,
): string {
  return `${accountId ?? ''}:${sessionId}`
}

/** Records a live window's settled page ranges so returning to the session skips bootstrap. */
export function rememberLiveWindowRanges(
  convex: ConvexReactClient,
  accountId: string | null | undefined,
  sessionId: Id<'sessions'>,
  pages: WindowPage[],
): void {
  if (pages.length === 0 || pages.some((page) => page.split || !page.data)) {
    return
  }
  const map = getClientMap(convex)
  const key = sessionKey(accountId, sessionId)
  map.delete(key)
  map.set(
    key,
    pages.map((page) => page.range),
  )
  while (map.size > MAX_REMEMBERED_SESSIONS) {
    const oldest = map.keys().next().value
    if (oldest === undefined) break
    map.delete(oldest)
  }
}

/** Restores remembered live pages when every range is still warm in the Convex client cache. */
export function restoreCachedLiveWindowPages(
  convex: ConvexReactClient,
  accountId: string | null | undefined,
  sessionId: Id<'sessions'>,
): WindowPage[] | null {
  const map = rememberedByClient.get(convex)
  if (!map) return null
  const key = sessionKey(accountId, sessionId)
  const ranges = map.get(key)
  if (!ranges?.length) return null

  const pages: WindowPage[] = []
  for (const range of ranges) {
    const request = rangeRequest(sessionId, range, 'newer')
    const data = convex
      .watchQuery(request.query, request.args)
      .localQueryResult() as WindowResult | Error | undefined
    if (!data || data instanceof Error) {
      map.delete(key)
      return null
    }
    pages.push({ range, data })
  }

  // Refresh LRU recency on hit
  map.delete(key)
  map.set(key, ranges)
  return pages
}

/** Reports whether the session's live window pages are already warm in the client cache. */
export function hasCachedLiveWindow(
  convex: ConvexReactClient,
  accountId: string | null | undefined,
  sessionId: Id<'sessions'>,
): boolean {
  return restoreCachedLiveWindowPages(convex, accountId, sessionId) !== null
}
