import { useAccountId } from '@/hooks/account-scope'
import { hasCachedLiveWindow } from '@/lib/chat/message-window-cache'
import { initialLiveWindowArgs } from '@/lib/chat/message-window-pages'
import { api } from '@cv/convex/_generated/api'
import type { Id } from '@cv/convex/_generated/dataModel'
import { type ConvexReactClient, useConvex } from 'convex/react'
import type { FunctionArgs, FunctionReference } from 'convex/server'
import { useCallback, useEffect, useRef } from 'react'

const PREWARM_EXTEND_MS = 10_000
const HOVER_PREWARM_DELAY_MS = 60
const PREWARM_DEDUPE_MS = 4_000
const MAX_PREWARM_DEDUPE = 64

const prewarmedAtByClient = new WeakMap<ConvexReactClient, Map<string, number>>()

function getDedupeMap(convex: ConvexReactClient): Map<string, number> {
  let map = prewarmedAtByClient.get(convex)
  if (!map) {
    map = new Map()
    prewarmedAtByClient.set(convex, map)
  }
  return map
}

function warmIfCold<Query extends FunctionReference<'query'>>(
  convex: ConvexReactClient,
  query: Query,
  args: FunctionArgs<Query>,
): void {
  const existing = convex.watchQuery(query, args).localQueryResult()
  if (existing !== undefined) return
  convex.prewarmQuery({
    query,
    args,
    extendSubscriptionFor: PREWARM_EXTEND_MS,
  })
}

/** Prewarms the core session-switch queries so clicking a session starts warm. */
export function prewarmSession(
  convex: ConvexReactClient,
  accountId: string | null | undefined,
  sessionId: Id<'sessions'>,
  activeAgentId?: Id<'agents'>,
): void {
  if (typeof convex.prewarmQuery !== 'function') return

  const dedupe = getDedupeMap(convex)
  const key = `${accountId ?? ''}:${sessionId}:${activeAgentId ?? ''}`
  const now = Date.now()
  const last = dedupe.get(key)
  if (last !== undefined && now - last < PREWARM_DEDUPE_MS) return
  dedupe.delete(key)
  dedupe.set(key, now)
  while (dedupe.size > MAX_PREWARM_DEDUPE) {
    const oldest = dedupe.keys().next().value
    if (oldest === undefined) break
    dedupe.delete(oldest)
  }

  warmIfCold(convex, api.sessions.get, { sessionId })
  if (!hasCachedLiveWindow(convex, accountId, sessionId)) {
    warmIfCold(convex, api.chat.messagesWindow, initialLiveWindowArgs(sessionId))
  }
  warmIfCold(convex, api.chat.processingMessageSegments, { sessionId })
  warmIfCold(convex, api.chat.getActiveStream, { sessionId })
  warmIfCold(convex, api.sessions.getState, { sessionId })
  warmIfCold(convex, api.sessions.getMode, { sessionId })
  warmIfCold(convex, api.sessionAgents.list, { sessionId })
  warmIfCold(convex, api.userSessions.mine, { sessionId })
  if (activeAgentId) {
    warmIfCold(convex, api.agents.get, { agentId: activeAgentId })
  }
}

/** Schedules debounced hover prewarming and immediate press/focus prewarming. */
export function useSessionPrewarm(
  sessionId: Id<'sessions'>,
  activeAgentId: Id<'agents'> | undefined,
  isActive: boolean,
) {
  const convex = useConvex()
  const accountId = useAccountId()
  const timerRef = useRef<ReturnType<typeof setTimeout>>(undefined)

  const cancel = useCallback(() => {
    if (timerRef.current !== undefined) {
      clearTimeout(timerRef.current)
      timerRef.current = undefined
    }
  }, [])

  const immediate = useCallback(() => {
    cancel()
    if (isActive) return
    prewarmSession(convex, accountId, sessionId, activeAgentId)
  }, [cancel, isActive, convex, accountId, sessionId, activeAgentId])

  const schedule = useCallback(() => {
    cancel()
    if (isActive) return
    timerRef.current = setTimeout(() => {
      timerRef.current = undefined
      prewarmSession(convex, accountId, sessionId, activeAgentId)
    }, HOVER_PREWARM_DELAY_MS)
  }, [cancel, isActive, convex, accountId, sessionId, activeAgentId])

  useEffect(() => cancel, [cancel])

  return { schedule, cancel, immediate }
}
