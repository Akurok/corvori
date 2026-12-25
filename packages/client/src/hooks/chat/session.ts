import { useCachedQuery } from '@/hooks/convex-cache'
import type { SessionMode } from '@/lib/chat/modes'
import { nextSessionMode, resolveSessionMode, toggledSessionMode } from '@/lib/chat/modes'
import { taskPath } from '@/lib/chat/paths'
import { api } from '@cv/convex/_generated/api'
import type { Doc, Id } from '@cv/convex/_generated/dataModel'
import type { ApprovalMode } from '@cv/convex/validators/approvals'
import type { OptimisticLocalStore } from 'convex/browser'
import { useMutation } from 'convex/react'
import { createContext, useCallback, useContext, useEffect } from 'react'
import { useLocation } from 'wouter'
import { useLocationProperty } from 'wouter/use-browser-location'

type OptimisticSessionPatch =
  & Pick<Partial<Doc<'sessions'>>, 'reasoningEffort' | 'settings'>
  & {
    activeAgentId?: Id<'agents'>
    title?: string
  }

function mergePatch<T extends { settings?: Doc<'sessions'>['settings'] }>(
  session: T,
  patch: OptimisticSessionPatch,
): T {
  return {
    ...session,
    ...patch,
    ...(patch.settings
      ? { settings: { ...session.settings, ...patch.settings } }
      : {}),
  }
}

const currentSessionId = () =>
  location.pathname === '/'
    ? new URLSearchParams(location.search).get('id')
    : null
const noSession = () => null

type EmbeddedSession = {
  sessionId: Id<'sessions'>
  beforeSend?: () => Promise<void>
}

// A nested conversation must not change the outer chat route.
export const SessionScope = createContext<EmbeddedSession | undefined>(undefined)

/** Subscribes to `?id` alone to prevent unecessary re-renders. */
export function useActiveSessionId(): string | null {
  const scoped = useContext(SessionScope)
  const route = useLocationProperty(currentSessionId, noSession)
  return scoped?.sessionId ?? route
}

export function useActiveSessionQuery() {
  const activeSessionId = useActiveSessionId()
  return useCachedQuery(
    api.sessions.get,
    activeSessionId ? { sessionId: activeSessionId as Id<'sessions'> } : 'skip',
  )
}

export function useActiveSession() {
  return useActiveSessionQuery() ?? null
}

/** The active session's mutable state. */
export function useActiveSessionState() {
  const activeSessionId = useActiveSessionId()
  return (
    useCachedQuery(
      api.sessions.getState,
      activeSessionId
        ? { sessionId: activeSessionId as Id<'sessions'> }
        : 'skip',
    ) ?? null
  )
}

/** The active session's tool approval policy. */
export function useSessionApprovalMode() {
  const session = useActiveSession()
  const state = useActiveSessionState()
  const sessionId = session?._id
  const mode: ApprovalMode = state?.toolApprovals?.mode ?? 'ask'

  const mutate = useMutation(api.sessions.setApprovalMode).withOptimisticUpdate(
    (store, args) => {
      const queryArgs = { sessionId: args.sessionId }
      const current = store.getQuery(api.sessions.getState, queryArgs)
      if (!current) return
      const { mode: _mode, ...remembered } = current.toolApprovals ?? {}
      store.setQuery(api.sessions.getState, queryArgs, {
        ...current,
        toolApprovals: args.mode === 'unrestricted'
          ? { ...remembered, mode: args.mode }
          : remembered,
      })
    },
  )

  const setMode = useCallback(
    async (target: ApprovalMode) => {
      if (sessionId) await mutate({ sessionId, mode: target })
    },
    [mutate, sessionId],
  )

  const toggleMode = useCallback(
    () => setMode(mode === 'ask' ? 'unrestricted' : 'ask'),
    [mode, setMode],
  )

  return { mode, setMode, toggleMode }
}

/** Updates composer mode without optimistically replacing the session. */
export function useSessionMode(
  session: Pick<Doc<'sessions'>, '_id' | 'mode'> | null,
  fallbackSessionId?: Id<'sessions'> | null,
) {
  const sessionId = session?._id ?? fallbackSessionId ?? undefined
  const sessionMode = useCachedQuery(
    api.sessions.getMode,
    sessionId ? { sessionId } : 'skip',
  )
  const mode = resolveSessionMode(sessionMode ?? session?.mode)

  const mutate = useMutation(api.sessions.setMode).withOptimisticUpdate(
    (store, { sessionId, mode }) =>
      store.setQuery(api.sessions.getMode, { sessionId }, mode),
  )

  const setMode = useCallback(
    async (target: SessionMode) => {
      if (sessionId) await mutate({ sessionId, mode: target })
    },
    [mutate, sessionId],
  )

  const cycleMode = useCallback(
    () => setMode(nextSessionMode(mode)),
    [mode, setMode],
  )

  const toggleMode = useCallback(
    (target: SessionMode) => setMode(toggledSessionMode(mode, target)),
    [mode, setMode],
  )

  return { mode, setMode, cycleMode, toggleMode }
}

export function useValidatedSessionId(): string | null {
  const activeSessionId = useActiveSessionId()
  const [, navigate] = useLocation()

  const session = useCachedQuery(
    api.sessions.get,
    activeSessionId ? { sessionId: activeSessionId as Id<'sessions'> } : 'skip',
  )

  useEffect(() => {
    if (!activeSessionId || session !== null) return
    if (activeSessionId !== currentSessionId()) return
    const taskId: unknown = history.state?.originatingTaskId
    navigate(typeof taskId === 'string' ? taskPath(taskId) : '/', {
      replace: true,
    })
  }, [activeSessionId, session, navigate])

  return activeSessionId && session !== null ? activeSessionId : null
}

export type ActiveSessionStatus = 'loading' | 'loaded' | 'none'

export function useActiveSessionStatus(): ActiveSessionStatus {
  const activeSessionId = useActiveSessionId()
  const session = useCachedQuery(
    api.sessions.get,
    activeSessionId ? { sessionId: activeSessionId as Id<'sessions'> } : 'skip',
  )
  if (!activeSessionId) return 'none'
  return session === undefined ? 'loading' : 'loaded'
}

/** The current user's own membership row for the active session. */
export function useMyMembership() {
  const activeSessionId = useActiveSessionId()
  return useCachedQuery(
    api.userSessions.mine,
    activeSessionId ? { sessionId: activeSessionId as Id<'sessions'> } : 'skip',
  )
}

/** Timestamp until the user can send again. */
export function useSendCooldownUntil(): number | null {
  const session = useActiveSession()
  const membership = useMyMembership()
  const slowModeMs = session?.settings?.slowModeMs ?? 0

  return slowModeMs <= 0 || !membership?.lastSendAt
    ? null
    : membership.lastSendAt + slowModeMs
}

export function optimisticallyPatchSession(
  store: OptimisticLocalStore,
  sessionId: Id<'sessions'>,
  patch: OptimisticSessionPatch,
) {
  const session = store.getQuery(api.sessions.get, { sessionId })
  if (session) {
    store.setQuery(api.sessions.get, { sessionId }, mergePatch(session, patch))
  }

  const listPatch = {
    ...('title' in patch ? { title: patch.title } : {}),
    ...('activeAgentId' in patch ? { activeAgentId: patch.activeAgentId } : {}),
  }
  if (Object.keys(listPatch).length === 0) return

  for (const { args, value } of store.getAllQueries(api.sessions.list)) {
    if (!value) continue
    store.setQuery(api.sessions.list, args, {
      ...value,
      page: value.page.map((item) =>
        item._id === sessionId ? { ...item, ...listPatch } : item
      ),
    })
  }

  const sidebarItem = store.getQuery(api.sessions.sidebarItem, { sessionId })
  if (sidebarItem) {
    store.setQuery(api.sessions.sidebarItem, { sessionId }, {
      ...sidebarItem,
      item: { ...sidebarItem.item, ...listPatch },
    })
  }
}
