import { useActiveSessionId } from '@/hooks/chat/session'
import { createUsableContext } from '@/hooks/context'
import { useCachedQuery } from '@/hooks/convex-cache'
import { hasInFlightTool, hasVisibleMessageContent, messageActivitySignature } from '@/lib/chat/messages'
import type { ActiveStream } from '@/lib/chat/stream'
import { createStreamStore, type StreamStore } from '@/lib/chat/stream-store'
import { api } from '@cv/convex/_generated/api'
import type { Id } from '@cv/convex/_generated/dataModel'
import type { ChatStatus, UIMessage } from 'ai'
import { type ReactNode, useEffect, useLayoutEffect, useState, useSyncExternalStore } from 'react'

const [StreamStoreContext, useStreamStore] = createUsableContext<StreamStore>(
  'StreamStore',
)

export { useStreamStore }

function createSeededStreamStore(stream: ActiveStream | null): StreamStore {
  const store = createStreamStore()
  store.sync(stream)
  return store
}

export function StreamStoreProvider({ children }: { children: ReactNode }) {
  const activeSessionId = useActiveSessionId()

  const stream = useCachedQuery(
    api.chat.getActiveStream,
    activeSessionId ? { sessionId: activeSessionId as Id<'sessions'> } : 'skip',
  ) ?? null

  const [storeState, setStoreState] = useState(() => ({
    sessionId: activeSessionId,
    store: createSeededStreamStore(stream),
  }))
  const store = storeState.sessionId === activeSessionId
    ? storeState.store
    : createSeededStreamStore(stream)
  if (store !== storeState.store) {
    setStoreState({ sessionId: activeSessionId, store })
  }

  useLayoutEffect(() => {
    store.sync(stream)
  }, [store, stream])

  return (
    <StreamStoreContext.Provider value={store}>
      {children}
    </StreamStoreContext.Provider>
  )
}

export function useChatStatus(): ChatStatus {
  const store = useStreamStore()
  return useSyncExternalStore(store.subscribe, store.getNormalizedStatus)
}

export function useStreamRawStatus() {
  const store = useStreamStore()
  return useSyncExternalStore(store.subscribe, store.getRawStatus)
}

export function useStreamProcessingMessageId(): Id<'messages'> | undefined {
  const store = useStreamStore()
  return useSyncExternalStore(store.subscribe, store.getProcessingMessageId)
}

export function useStreamInvokedBy(): Id<'users'> | undefined {
  const store = useStreamStore()
  return useSyncExternalStore(store.subscribe, store.getInvokedBy)
}

export function useStreamAgentId(): Id<'agents'> | undefined {
  const store = useStreamStore()
  return useSyncExternalStore(store.subscribe, store.getAgentId)
}

export function useStreamAwaitingApproval(): boolean {
  return useStreamRawStatus() === 'awaiting_approval'
}

/** True while the turn waits on questions, not on a yield request. */
export function useStreamAwaitingAnswer(): boolean {
  const awaitingInput = useStreamRawStatus() === 'awaiting_input'
  const yieldRequest = useStreamYield()
  const store = useStreamStore()
  const execInputPending = useSyncExternalStore(store.subscribe,
    store.getExecInputPending)
  return execInputPending || (awaitingInput && !yieldRequest)
}

/** The yield request the parked turn is waiting on, if any. */
export function useStreamYield(): ActiveStream['yield'] {
  const store = useStreamStore()
  return useSyncExternalStore(store.subscribe, store.getYield)
}

/** Scheduled claim time of a debounced stream (agent debounce mechanism). */
export function useStreamFireAt(): number | undefined {
  const store = useStreamStore()
  return useSyncExternalStore(store.subscribe, store.getFireAt)
}

export function useIsMessageStreaming(messageId: string): boolean {
  const store = useStreamStore()
  return useSyncExternalStore(
    store.subscribe,
    () => store.getProcessingMessageId() === messageId,
  )
}

export function useStreamInactivity(message: UIMessage): boolean {
  const isStreaming = useIsMessageStreaming(message.id)
  const isAwaitingApproval = useStreamAwaitingApproval()
  const isWaitingActive = isStreaming && !isAwaitingApproval
  const idle = useStreamIdle(messageActivitySignature(message), isWaitingActive)

  if (!isWaitingActive) return false
  if (hasInFlightTool(message)) return false

  return !hasVisibleMessageContent(message) || idle
}

const STREAM_IDLE_MS = 1000

function useStreamIdle(signature: string, active: boolean): boolean {
  const [idleSignature, setIdleSignature] = useState<string | null>(null)

  useEffect(() => {
    if (!active) return
    const timer = setTimeout(() => setIdleSignature(signature), STREAM_IDLE_MS)
    return () => clearTimeout(timer)
  }, [signature, active])

  return active && idleSignature === signature
}
