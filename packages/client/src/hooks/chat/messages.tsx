import { useMessageWindow } from '@/hooks/chat/message-window'
import { useActiveSessionId } from '@/hooks/chat/session'
import { useSettings } from '@/hooks/chat/settings'
import { useChatStatus, useStreamProcessingMessageId, useStreamStore } from '@/hooks/chat/stream'
import { createUsableContext } from '@/hooks/context'
import { ChatError, ChatWarning, RateLimitError } from '@/lib/chat/errors'
import { createMessageStore, type MessageStore, type MessageStoreInput, type MessageWindowMetadata, type WindowControls } from '@/lib/chat/message-store'
import { convertMessages, isVisibleMessage, runningShellSender } from '@/lib/chat/messages'
import { projectNoteRows } from '@/lib/chat/note-rows'
import { noteExpansion } from '@/lib/chat/note-state'
import type { MessageRow } from '@/lib/chat/rows'
import { isTranscriptDivider } from '@/lib/chat/sender-groups'
import { isOngoingStream } from '@/lib/chat/stream'
import { openToolBlock } from '@/lib/chat/tool-expansion'
import type { UIMetadata } from '@/lib/chat/types'
import { indexWorkRows } from '@/lib/chat/work-rows'
import { isWaitingForegroundShell, type ShellRowSource, waitingShellsByRow } from '@/lib/chat/work-shells'
import { workExpansion } from '@/lib/chat/work-state'
import type { Id } from '@cv/convex/_generated/dataModel'
import { DEFAULT_SETTINGS } from '@cv/convex/model/defaults'
import type { UIMessage } from 'ai'
import { type ReactNode, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'

import { useSessionJobs } from './terminals'
import { useIsWorkspaceAdmin } from './tools'

const [MessageStoreContext, useMessageStore] = createUsableContext<MessageStore>(
  'MessageStore',
)

export { useMessageStore }

function createSeededMessageStore(input: MessageStoreInput): MessageStore {
  const store = createMessageStore()
  store.sync(input)
  return store
}

export function ChatMessagesProvider({ children }: { children: ReactNode }) {
  const activeSessionId = useActiveSessionId() as Id<'sessions'> | null
  const settings = useSettings()

  const { messages, meta, controls } = useMessageWindow(activeSessionId)

  const converted = useMemo(() => {
    const conversion = convertMessages(messages)
    const filtered = conversion.messages.filter((message) =>
      isVisibleMessage(message, conversion.byId.get(message.id))
    )
    return { ...conversion, messages: filtered }
  }, [messages])

  const groupBySender = settings?.groupBySender
    ?? DEFAULT_SETTINGS.groupBySender

  const storeInput = useMemo<MessageStoreInput>(
    () => ({
      results: converted.messages,
      controls,
      meta,
      messageMetaByMessage: converted.byId,
      partMetaByMessage: converted.partMetaById,
      groupBySender,
    }),
    [converted, controls, meta, groupBySender],
  )

  const [storeState, setStoreState] = useState(() => ({
    sessionId: activeSessionId,
    store: createSeededMessageStore(storeInput),
  }))
  const store = storeState.sessionId === activeSessionId
    ? storeState.store
    : createSeededMessageStore(storeInput)
  if (store !== storeState.store) {
    setStoreState({ sessionId: activeSessionId, store })
  }

  useLayoutEffect(() => {
    store.sync(storeInput)
  }, [store, storeInput])

  return (
    <MessageStoreContext.Provider value={store}>
      {children}
    </MessageStoreContext.Provider>
  )
}

export function useMessageIds(): string[] {
  const store = useMessageStore()
  return useSyncExternalStore(store.subscribe, store.getIds)
}

export function useMessageRows(): MessageRow[] {
  const store = useMessageStore()
  const rows = useSyncExternalStore(store.subscribe, store.getRows)
  const openNotes = useSyncExternalStore(
    noteExpansion.subscribe,
    noteExpansion.getSnapshot,
  )
  const noteTransitions = useSyncExternalStore(
    noteExpansion.subscribe,
    noteExpansion.getProjection,
  )
  const open = useSyncExternalStore(
    workExpansion.subscribe,
    workExpansion.getSnapshot,
  )
  const transitions = useSyncExternalStore(
    workExpansion.subscribe,
    workExpansion.getProjection,
  )
  const waiting = useWaitingShells(rows, store)
  const index = useMemo(() => indexWorkRows(rows), [rows])
  const sessionId = useActiveSessionId() ?? undefined
  const previousIndex = useRef(index)

  useLayoutEffect(() => {
    const previous = previousIndex.current
    previousIndex.current = index
    finishStagedWork((id) => previous.has(id) && !index.has(id))
  }, [index])

  useLayoutEffect(
    () => () => finishStagedWork(previousIndex.current.has),
    [sessionId],
  )

  return useMemo(
    () =>
      projectNoteRows(
        index.project(open, transitions, waiting),
        openNotes,
        noteTransitions,
      ),
    [index, open, transitions, waiting, openNotes, noteTransitions],
  )
}

function finishStagedWork(shouldFinish: (id: string) => boolean) {
  for (const [id, transition] of workExpansion.getProjection()) {
    if (transition.detailWindow && shouldFinish(id)) {
      workExpansion.setOpen(id, true)
    }
  }
}

function useWaitingShells(rows: MessageRow[], store: MessageStore) {
  const activeSessionId = useActiveSessionId() as Id<'sessions'> | null
  const isAdmin = useIsWorkspaceAdmin()
  const { jobs } = useSessionJobs(activeSessionId, isAdmin)

  const source = useMemo(
    () => ({
      jobs,
      getMessage: store.getMessage,
      getMetadata: store.getMessageMetadata,
    }),
    [jobs, store],
  )
  // A part can acquire its job ID or settle without changing the row keys.
  const hasPrompt = jobs.some(isWaitingForegroundShell)
  const messages = useSyncExternalStore(store.subscribe,
    () => hasPrompt ? store.getResults() : undefined)
  const waiting = useMemo(
    () => waitingShellsByRow(messages ? rows : [], source),
    [messages, rows, source],
  )
  useRevealShellPrompts(activeSessionId ?? undefined, source.jobs, waiting)
  return waiting
}

/** Reveal once per wait, even if its row leaves and re-enters the loaded window. */
function useRevealShellPrompts(
  sessionId: string | undefined,
  jobs: ShellRowSource['jobs'],
  waiting: ReturnType<typeof waitingShellsByRow>,
) {
  const revealed = useRef(new Set<string>())
  useLayoutEffect(() => {
    const key = (jobId: string) => JSON.stringify([sessionId, jobId])
    const current = new Set(
      jobs.filter(isWaitingForegroundShell).map((job) => key(job.jobId)),
    )
    for (const id of revealed.current) {
      if (!current.has(id)) revealed.current.delete(id)
    }
    for (const shells of waiting.values()) {
      for (const shell of shells) {
        const id = key(shell.jobId)
        if (revealed.current.has(id)) continue
        revealed.current.add(id)
        if (shell.workId) workExpansion.setOpen(shell.workId, true)
        openToolBlock(shell.messageId, shell.toolCallId)
      }
    }
  }, [jobs, sessionId, waiting])
}

export function useWindowMetadata(): MessageWindowMetadata {
  const store = useMessageStore()
  return useSyncExternalStore(store.subscribe, store.getWindowMetadata)
}

export function useWindowControls(): WindowControls {
  const store = useMessageStore()
  return useSyncExternalStore(store.subscribe, store.getControls)
}

/** Whether newer messages have arrived while the user is scrolled up. */
export function useUnseenTailActivity(isAtBottom: boolean): boolean {
  const store = useMessageStore()
  const ids = useSyncExternalStore(store.subscribe, store.getIds)
  const { isAtLiveTail } = useWindowMetadata()
  const [unseenState, setUnseenState] = useState({ store, unseen: false })
  const seenRef = useRef<{ store: MessageStore; id: string | undefined }>({
    store,
    id: undefined,
  })
  const unseen = unseenState.store === store && unseenState.unseen

  useEffect(() => {
    const last = ids[ids.length - 1]
    const seen = seenRef.current.store === store
      ? seenRef.current.id
      : undefined

    const caughtUp = isAtBottom
      || !isAtLiveTail
      || seen === undefined
      || !store.getMessage(seen)

    if (caughtUp) {
      seenRef.current = { store, id: last }
      setUnseenState((current) =>
        current.store === store && !current.unseen
          ? current
          : { store, unseen: false }
      )
      return
    }

    const nextUnseen = last !== undefined && last !== seen
    setUnseenState((current) =>
      current.store === store && current.unseen === nextUnseen
        ? current
        : { store, unseen: nextUnseen }
    )
  }, [ids, isAtBottom, isAtLiveTail, store])

  return unseen
}

/** Only use this in leaf components, as it re-renders on every stream delta. */
export function useAllMessages(): UIMessage[] {
  const store = useMessageStore()
  return useSyncExternalStore(store.subscribe, store.getResults)
}

/** Granular single message hook. */
export function useChatMessage(messageId: string) {
  const store = useMessageStore()
  const message = useSyncExternalStore(store.subscribe, () => store.getMessage(messageId))
  const isLast = useSyncExternalStore(store.subscribe, () => store.getIsLast(messageId))
  const agentId = useSyncExternalStore(store.subscribe, () => store.getagentId(messageId))
  const messageMeta = useSyncExternalStore(store.subscribe,
    () => store.getMessageMetadata(messageId))
  const partMeta = useSyncExternalStore(store.subscribe,
    () => store.getPartMetadata(messageId))

  return { message, isLast, agentId, messageMeta, partMeta }
}

/** The user whose `$ <command>` is still running at the tail, if any. */
export function useRunningShellSender(): string | null {
  const store = useMessageStore()
  return useSyncExternalStore(store.subscribe, () => runningShellSender(store))
}

/** Whether the session has messages newer than the given one. */
export function useHasNewerMessages(messageId: string): boolean {
  const store = useMessageStore()
  const isLast = useSyncExternalStore(store.subscribe, () => store.getIsLast(messageId))
  const { canLoadNewer } = useWindowMetadata()
  return !isLast || canLoadNewer
}

/** Checks whether the live transcript ends here while the next output is still hidden. */
export function useIsAwaitingVisibleContinuation(messageId: string): boolean {
  const store = useMessageStore()
  const active = isOngoingStream(useChatStatus())
  const processingId = useStreamProcessingMessageId()

  return useSyncExternalStore(store.subscribe, () => {
    if (!active || !store.getWindowMetadata().isAtLiveTail) return false
    if (processingId && store.getMessage(processingId)) return false

    const ids = store.getIds()
    for (let index = ids.length - 1; index >= 0; index--) {
      const id = ids[index]
      const record = store.getMessageMetadata(id)
      if (!record?.hidden || isTranscriptDivider(record)) {
        return id === messageId
      }
    }
    return false
  })
}

export function useChatError(
  dismissedKeys?: ReadonlySet<string>,
): Error | null {
  const streamStore = useStreamStore()
  const rawStatus = useSyncExternalStore(
    streamStore.subscribe,
    streamStore.getRawStatus,
  )
  const retryAt = useSyncExternalStore(
    streamStore.subscribe,
    streamStore.getRetryAt,
  )
  const retryError = useSyncExternalStore(
    streamStore.subscribe,
    streamStore.getRetryError,
  )
  const attempt = useSyncExternalStore(
    streamStore.subscribe,
    streamStore.getAttempt,
  )
  const streamId = useSyncExternalStore(
    streamStore.subscribe,
    streamStore.getStreamId,
  )
  const store = useMessageStore()
  const ids = useSyncExternalStore(store.subscribe, store.getIds)

  // For error propagation
  const metaByMessage = useSyncExternalStore(
    store.subscribe,
    store.getMessageMetaMap,
  )

  return useMemo(() => {
    if (rawStatus === 'retrying' && retryAt !== undefined) {
      return new RateLimitError(0, attempt ?? 0, 0, retryAt)
    }
    if (retryError) {
      const key = `retry:${streamId}:${retryError}`
      if (!dismissedKeys?.has(key)) {
        return new ChatError(retryError, 500, key)
      }
    }

    const lastId = ids[ids.length - 1]
    const error = lastId
      ? metaByMessage.get(lastId)?.metadata?.error
      : undefined

    if (error) {
      const key = `error:${lastId}:${error}`
      if (!dismissedKeys?.has(key)) return new ChatError(error, 500, key)
    }

    for (let index = ids.length - 1; index >= 0; index--) {
      const id = ids[index]
      const warnings = metaByMessage.get(id)?.metadata?.warnings ?? []

      for (const [warningIndex, warning] of warnings.entries()) {
        const key = `${id}:${warningIndex}:${warning}`
        if (!dismissedKeys?.has(key)) return new ChatWarning(warning, key)
      }
    }

    return null
  }, [
    rawStatus,
    retryAt,
    retryError,
    attempt,
    streamId,
    ids,
    metaByMessage,
    dismissedKeys,
  ])
}

export function useChatMetadata(): UIMetadata | undefined {
  const store = useMessageStore()
  const ids = useSyncExternalStore(store.subscribe, store.getIds)
  const metaByMessage = useSyncExternalStore(
    store.subscribe,
    store.getMessageMetaMap,
  )
  const usage = findLatestUsage(ids, metaByMessage)

  return usage ? { usage } : undefined
}

function findLatestUsage(
  ids: string[],
  metaByMessage: Map<string, { metadata?: { usage?: UIMetadata['usage'] } }>,
): UIMetadata['usage'] | undefined {
  for (let index = ids.length - 1; index >= 0; index--) {
    const usage = metaByMessage.get(ids[index])?.metadata?.usage
    if (usage) return usage
  }
}
