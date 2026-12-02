import type { api } from '@cv/convex/_generated/api'
import { MESSAGE_PAGE_BUDGET_BYTES } from '@cv/core/const'
import type { ConvexReactClient } from 'convex/react'
import type { FunctionArgs, FunctionReturnType } from 'convex/server'
import { type FunctionReference, getFunctionName } from 'convex/server'

type MessageWindowArgs = FunctionArgs<typeof api.chat.messagesWindow>
type MessagesWindowResult = FunctionReturnType<typeof api.chat.messagesWindow>

/** Supplies cached or explicitly deferred window responses without module mocks. */
export function messageWindowClient(
  read: (args: MessageWindowArgs) => MessagesWindowResult,
) {
  const calls: MessageWindowArgs[] = []
  const cache = new Map<string, unknown>()
  const watched = new Map<string, MessageWindowArgs>()
  const pending = new Map<string, MessageWindowArgs>()
  const listeners = new Set<() => void>()
  let deferred = false
  const client = {
    watchQuery(reference: FunctionReference<'query'>, args: MessageWindowArgs) {
      const name = getFunctionName(reference)
      const key = `${name}:${JSON.stringify(args)}`
      return {
        onUpdate(callback: () => void) {
          listeners.add(callback)
          return () => listeners.delete(callback)
        },
        localQueryResult() {
          if (!cache.has(key)) {
            if (name === 'chat:messagesWindow') {
              calls.push(args)
              watched.set(key, args)
              const shouldDefer =
                deferred &&
                (!args.range || args.budgetBytes === MESSAGE_PAGE_BUDGET_BYTES)
              if (shouldDefer) pending.set(key, args)
              cache.set(key, shouldDefer ? undefined : read(args))
            } else {
              cache.set(key, name === 'chat:replyAttachment' ? null : [])
            }
          }
          return cache.get(key)
        },
        localQueryLogs: () => [],
        journal: () => undefined,
      }
    },
  } as unknown as ConvexReactClient
  return {
    client,
    calls,
    defer() {
      deferred = true
    },
    resolve() {
      deferred = false
      for (const [key, args] of pending) cache.set(key, read(args))
      pending.clear()
      listeners.forEach((listener) => listener())
    },
    refresh() {
      for (const [key, args] of watched) {
        if (!pending.has(key)) cache.set(key, read(args))
      }
      listeners.forEach((listener) => listener())
    },
    resolveNext() {
      const next = pending.entries().next().value
      if (!next) return
      const [key, args] = next
      cache.set(key, read(args))
      pending.delete(key)
      listeners.forEach((listener) => listener())
    },
  }
}

type WindowEntry = MessagesWindowResult['page'][number]

/** Applies the same direction and segment boundaries as the transcript query. */
export function readMessageWindow(
  history: WindowEntry[],
  args: MessageWindowArgs,
): MessagesWindowResult {
  const segments = history.flatMap((message) =>
    message.segments.map((segment) => ({ message, segment })),
  )
  const { anchor, anchorSegment, direction, range } = args
  const at =
    anchor &&
    ('position' in anchor
      ? anchor.position
      : history.find((message) => message._id === anchor.messageId)?.position)
  if (!range && anchor && 'messageId' in anchor && !at) {
    return { page: [], hasOlder: false, hasNewer: false, atTail: false }
  }
  const forward = direction === 'newer'
  const candidates = segments.filter(({ message, segment }) => {
    const { position } = message
    const { segmentIndex } = segment
    if (range) {
      const { lower, upper } = range
      const selectedSegment = (edge: typeof lower) =>
        edge?.selectedVersion !== undefined &&
        edge.selectedVersion !== message.selectedVersion
          ? 0
          : edge?.segmentIndex
      const afterLower =
        !lower ||
        position > lower.position ||
        (position === lower.position && segmentIndex >= selectedSegment(lower)!)
      const beforeUpper =
        !upper ||
        position < upper.position ||
        (position === upper.position && segmentIndex < selectedSegment(upper)!)
      return afterLower && beforeUpper
    }
    if (!at) return true
    if (position !== at) return forward ? position > at : position < at
    if (args.anchorInclusive === false) return false
    if (anchorSegment === undefined) return true
    return forward
      ? segmentIndex >= anchorSegment
      : segmentIndex <= anchorSegment
  })
  if (!forward) candidates.reverse()

  const records = new Map<string, WindowEntry>()
  const loaded = []
  let bytes = 0
  for (const item of candidates) {
    const { message, segment } = item
    let row = records.get(message._id)
    if (loaded.length && bytes >= (args.budgetBytes ?? Infinity)) break
    if (!row) {
      if (records.size >= args.limit) break
      row = { ...message, segments: [], sizeBytes: 0 }
      records.set(message._id, row)
    }
    row.segments.push(segment)
    row.sizeBytes += segment.sizeBytes
    bytes += segment.sizeBytes
    loaded.push(item)
  }
  const page = [...records.values()]
  if (!forward) {
    loaded.reverse()
    page.reverse()
    for (const row of page) row.segments.reverse()
  }
  for (const row of page) {
    const original = history.find((message) => message._id === row._id)!
    row.hasOlderSegments = row.segments[0] !== original.segments[0]
    row.hasNewerSegments = row.segments.at(-1) !== original.segments.at(-1)
  }
  const older = loaded[0]
  const newer = loaded.at(-1)
  const hasOlder = older ? older !== segments[0] : false
  const hasNewer = newer ? newer !== segments.at(-1) : false
  return {
    page,
    hasOlder,
    hasNewer,
    atTail: !hasNewer,
    hasMoreInRange: candidates.length > loaded.length,
  }
}
