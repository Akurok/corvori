import { useQuery } from 'convex/react'
import type { FunctionReference, FunctionReturnType } from 'convex/server'
import { useCallback, useEffect, useMemo, useRef, useSyncExternalStore } from 'react'

type UrlMapQuery = FunctionReference<
  'query',
  'public',
  { ids: string[] },
  Record<string, unknown>
>

const MAX_CACHE_ENTRIES = 500
const EMPTY_IDS: readonly string[] = []

function sameValue(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true
  if (
    typeof a !== 'object'
    || typeof b !== 'object'
    || a === null
    || b === null
  ) {
    return false
  }
  const aRecord = a as Record<string, unknown>
  const bRecord = b as Record<string, unknown>
  const aKeys = Object.keys(aRecord)
  const bKeys = Object.keys(bRecord)
  if (aKeys.length !== bKeys.length) return false
  return aKeys.every(
    (key) => Object.hasOwn(bRecord, key) && sameValue(aRecord[key], bRecord[key]),
  )
}

function sameIds(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((id, index) => id === b[index])
}

export function createMediaUrlStore<Q extends UrlMapQuery>(query: Q) {
  type Value = FunctionReturnType<Q>[string]

  const activeCounts = new Map<string, number>()
  let idsSnapshot: string[] = []
  let idsFlushQueued = false
  const idListeners = new Set<() => void>()

  const cache = new Map<string, Value>()
  const listenersById = new Map<string, Set<() => void>>()
  let cacheSnapshot: Record<string, Value> = {}
  const allCacheListeners = new Set<() => void>()

  function subscribeIds(listener: () => void) {
    idListeners.add(listener)
    return () => idListeners.delete(listener)
  }

  function subscribeCache(listener: () => void) {
    allCacheListeners.add(listener)
    return () => allCacheListeners.delete(listener)
  }

  function subscribeId(id: string, listener: () => void) {
    let set = listenersById.get(id)
    if (!set) {
      set = new Set()
      listenersById.set(id, set)
    }
    set.add(listener)
    return () => {
      set.delete(listener)
      if (set.size === 0) listenersById.delete(id)
    }
  }

  function subscribeMany(ids: readonly string[], listener: () => void) {
    if (ids.length === 0) return () => {}
    const unsubscribes = ids.map((id) => subscribeId(id, listener))
    return () => {
      for (const unsubscribe of unsubscribes) unsubscribe()
    }
  }

  function scheduleIdsFlush() {
    if (idsFlushQueued) return
    idsFlushQueued = true
    queueMicrotask(() => {
      idsFlushQueued = false
      const next = [...activeCounts.keys()].sort()
      if (sameIds(idsSnapshot, next)) return
      idsSnapshot = next
      idListeners.forEach((listener) => listener())
    })
  }

  /** Retains active subscriptions for `ids` until the returned cleanup runs. */
  function retain(ids: readonly (string | undefined)[]): () => void {
    const unique: string[] = []
    const seen = new Set<string>()
    for (const id of ids) {
      if (!id || seen.has(id)) continue
      seen.add(id)
      unique.push(id)
    }
    if (unique.length === 0) return () => {}

    let added = false
    for (const id of unique) {
      const next = (activeCounts.get(id) ?? 0) + 1
      activeCounts.set(id, next)
      if (next === 1) added = true
    }
    if (added) scheduleIdsFlush()

    let released = false
    return () => {
      if (released) return
      released = true
      let removed = false
      for (const id of unique) {
        const remaining = (activeCounts.get(id) ?? 0) - 1
        if (remaining <= 0) {
          activeCounts.delete(id)
          removed = true
        } else {
          activeCounts.set(id, remaining)
        }
      }
      if (removed) scheduleIdsFlush()
    }
  }

  function touch(id: string, value: Value) {
    cache.delete(id)
    cache.set(id, value)
  }

  function evictInactive() {
    if (cache.size <= MAX_CACHE_ENTRIES) return
    for (const id of cache.keys()) {
      if (cache.size <= MAX_CACHE_ENTRIES) break
      if (!activeCounts.has(id)) cache.delete(id)
    }
  }

  function syncResult(
    queriedIds: readonly string[],
    next: Record<string, Value>,
  ) {
    const changedIds: string[] = []

    for (const [id, value] of Object.entries(next)) {
      const prev = cache.get(id)
      if (cache.has(id) && sameValue(prev, value)) {
        touch(id, prev as Value)
        continue
      }
      touch(id, value)
      changedIds.push(id)
    }

    for (const id of queriedIds) {
      if (!Object.hasOwn(next, id) && cache.delete(id)) {
        changedIds.push(id)
      }
    }

    evictInactive()
    if (changedIds.length === 0) return

    const targets = new Set<() => void>()
    for (const id of changedIds) {
      listenersById.get(id)?.forEach((listener) => targets.add(listener))
    }
    targets.forEach((listener) => listener())

    if (allCacheListeners.size > 0) {
      cacheSnapshot = Object.fromEntries(cache)
      allCacheListeners.forEach((listener) => listener())
    }
  }

  function Provider() {
    const ids = useSyncExternalStore(
      subscribeIds,
      () => idsSnapshot,
      () => idsSnapshot,
    )
    const result = useQuery(
      query as unknown as UrlMapQuery,
      ids.length ? { ids } : 'skip',
    )
    useEffect(() => {
      if (result) syncResult(ids, result as Record<string, Value>)
    }, [ids, result])
    return null
  }

  function useMediaUrls(): Record<string, Value> {
    return useSyncExternalStore(
      subscribeCache,
      () => {
        if (Object.keys(cacheSnapshot).length !== cache.size) {
          cacheSnapshot = Object.fromEntries(cache)
        }
        return cacheSnapshot
      },
      () => cacheSnapshot,
    )
  }

  function useMediaUrl(id?: string): Value | undefined {
    useEffect(() => (id ? retain([id]) : undefined), [id])
    const subscribe = useCallback(
      (listener: () => void) => (id ? subscribeId(id, listener) : () => {}),
      [id],
    )
    const getSnapshot = useCallback(
      () => (id ? cache.get(id) : undefined),
      [id],
    )
    return useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
  }

  /** Subscribes only to the given `ids` without re-rendering on unrelated updates. */
  function useMediaUrlMap(
    ids: readonly string[],
  ): Record<string, Value | undefined> {
    const idsKey = ids.join('\0')
    const uniqueIds = useMemo(
      () => idsKey ? [...new Set(idsKey.split('\0').filter(Boolean))] : EMPTY_IDS,
      [idsKey],
    )
    useEffect(() => retain(uniqueIds), [uniqueIds])

    const subscribe = useCallback(
      (listener: () => void) => subscribeMany(uniqueIds, listener),
      [uniqueIds],
    )
    const snapshotRef = useRef<
      {
        ids: readonly string[]
        value: Record<string, Value | undefined>
      } | null
    >(null)

    const getSnapshot = useCallback(() => {
      const prev = snapshotRef.current
      if (
        prev
        && prev.ids === uniqueIds
        && uniqueIds.every((id) => Object.is(prev.value[id], cache.get(id)))
      ) {
        return prev.value
      }
      const next: Record<string, Value | undefined> = {}
      for (const id of uniqueIds) next[id] = cache.get(id)
      snapshotRef.current = { ids: uniqueIds, value: next }
      return next
    }, [uniqueIds])

    return useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
  }

  return { Provider, useMediaUrl, useMediaUrlMap, useMediaUrls, retain }
}
