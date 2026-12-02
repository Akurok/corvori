import { parseViewPath } from '@/lib/view'
import { generateId } from '@cv/core/utils/id'
import type { AroundNavHandler } from 'wouter'

type Entry = {
  key: string
  chain: string
  index: number
  previousKey?: string
  previousHref?: string
}

type Destination = Entry & { href: string }

type Guard = {
  blocks: (from: URL, to: URL) => boolean
  prompt: (resume: () => void) => void
}

type BlockedTraversal = {
  guard: Guard
  to: Destination
}

const stateKey = 'corvoriNavigation'
const guards = new Set<Guard>()
const knownHrefs = new Map<string, string>()
let current: Destination | undefined
let returning: BlockedTraversal | undefined
let approvedKey: string | undefined
let traversedKey: string | undefined

function currentHref() {
  return location.pathname + location.search + location.hash
}

function navigationEntry(): Entry | undefined {
  return history.state?.[stateKey]
}

/** Identifies the current browser entry, even when two visits share a URL. */
export function navigationKey() {
  return navigationEntry()?.key ?? currentHref()
}

export function arrivedByTraversal() {
  const entry = navigationEntry()
  return !!entry && entry.key === traversedKey
}

function accept(entry: Entry, href: string) {
  current = { ...entry, href }
  knownHrefs.set(entry.key, href)
  if (knownHrefs.size > 256) {
    const oldest = knownHrefs.keys().next().value
    if (oldest) knownHrefs.delete(oldest)
  }
  return current
}

function initialize() {
  const existing = navigationEntry()
  if (existing) return accept(existing, currentHref())

  const key = generateId()
  const entry = { key, chain: key, index: 0 }
  const state = { ...history.state, [stateKey]: entry }
  history.replaceState(state, '')
  return accept(entry, currentHref())
}

function blockedBy(from: string, to: string) {
  const source = new URL(from, location.origin)
  const target = new URL(to, location.origin)
  return [...guards].find((guard) => guard.blocks(source, target))
}

export function registerNavigationGuard(guard: Guard) {
  guards.add(guard)
  return () => {
    guards.delete(guard)
  }
}

export function leavesView(name: string, from: URL, to: URL) {
  const present = (url: URL) =>
    parseViewPath(url.search).some((segment) => segment.name === name)
  return present(from) && (from.pathname !== to.pathname || !present(to))
}

/** Wraps Wouter navigation so links, buttons and redirects share a policy. */
export const navigateInHistory: AroundNavHandler = (navigate, to, options) => {
  const url = new URL(to, location.href)
  if (url.origin !== location.origin) return navigate(to, options)
  const href = url.pathname + url.search + url.hash
  const from = currentHref()
  if (href === from || returning) return

  const source = initialize()
  const guard = blockedBy(from, href)
  if (guard) {
    guard.prompt(() => {
      if (navigationKey() === source.key) {
        navigateInHistory(navigate, to, options)
      }
    })
    return
  }

  const entry = options?.replace
    ? (navigationEntry() ?? source)
    : {
      key: generateId(),
      chain: source.chain,
      index: source.index + 1,
      previousKey: source.key,
      previousHref: source.href,
    }
  const state = options?.replace ? history.state : {}
  const previous = current
  accept(entry, href)
  try {
    navigate(href, {
      ...options,
      state: { ...state, ...options?.state, [stateKey]: entry },
    })
  } catch (error) {
    current = previous
    knownHrefs.set(source.key, source.href)
    throw error
  }
}

/** Returns to an actual parent visit when it immediately preceded an editor. */
export function backToPrevious(pathname: string) {
  const entry = navigationEntry()
  if (!entry?.previousKey) return false
  const previous = knownHrefs.get(entry.previousKey) ?? entry.previousHref
  if (!previous || new URL(previous, location.origin).pathname !== pathname) {
    return false
  }
  history.back()
  return true
}

function finishReturn(source: Destination, pending: BlockedTraversal) {
  returning = undefined
  pending.guard.prompt(() => {
    if (navigationKey() !== source.key) return
    approvedKey = pending.to.key
    history.go(pending.to.index - source.index)
  })
}

function handlePop(event: PopStateEvent) {
  const entry = navigationEntry()
  const source = current
  const href = currentHref()
  if (!entry || !source || entry.chain !== source.chain) {
    returning = undefined
    approvedKey = undefined
    traversedKey = undefined
    initialize()
    return
  }
  if (returning) {
    event.stopImmediatePropagation()
    if (entry.key === source.key) finishReturn(source, returning)
    else history.go(source.index - entry.index)
    return
  }

  const approved = approvedKey === entry.key
  approvedKey = undefined
  const guard = approved ? undefined : blockedBy(source.href, href)
  if (guard && source.index !== entry.index) {
    event.stopImmediatePropagation()
    returning = { guard, to: { ...entry, href } }
    // Return to the original entry without replacing or pushing either URL.
    history.go(source.index - entry.index)
    return
  }
  traversedKey = entry.key
  accept(entry, href)
}

/** Observe traversal before Wouter publishes a temporarily blocked location. */
export function startNavigationHistory() {
  initialize()
  window.addEventListener('popstate', handlePop, true)
  return () => {
    window.removeEventListener('popstate', handlePop, true)
    current = undefined
    returning = undefined
    approvedKey = undefined
    traversedKey = undefined
    knownHrefs.clear()
  }
}
