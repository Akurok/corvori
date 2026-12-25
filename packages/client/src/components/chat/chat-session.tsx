import { ChatMessagesProvider, StreamStoreProvider, useAbortStream, useActiveSession, useActiveSessionId, useChatError, useChatStatus, useCompact, useEditMessage, useEditMessagePart, useMessageStore, useSendMessage, useSessionMode, useWorkspaceFileIndex } from '@/hooks/chat'
import { useComposerSubmission } from '@/hooks/chat/composer-submission'
import type { SubmitChatMessage } from '@/hooks/chat/send'
import { useNavPadding } from '@/hooks/nav-padding'
import type { PendingMessage } from '@/lib/chat'
import { ChatError, ChatWarning, RateLimitError } from '@/lib/chat/errors'
import { toast, toastError } from '@/lib/notifications'
import { generateId } from '@/lib/utils'
import { api } from '@cv/convex/_generated/api'
import type { Id } from '@cv/convex/_generated/dataModel'
import { useMutation, useQuery } from 'convex/react'
import { useCallback, useEffect, useRef, useState } from 'react'

import { ChatSessionView } from './chat-session-view'
import type { ChatProps } from './chat-types'
import { type MessageEditChange, MessageEditProvider } from './messages/editor'
import type { AgentItem } from './sessions/agent-combobox'
import { ShortcutsDialog } from './shortcuts'

type ChatSessionProps = Pick<ChatProps, 'width' | 'onError'> & {
  sessionId: string
  panelFooter?: React.ReactNode
  pendingMessage: PendingMessage | null
  onPendingStarted: () => void
  activeAgentName?: string
  activeAgentDisplay?: AgentItem
  onInitialPositionSettled?: () => void
}

export function ChatSession(props: ChatSessionProps) {
  return (
    <ChatMessagesProvider>
      <StreamStoreProvider>
        <ChatSessionContent {...props} />
      </StreamStoreProvider>
    </ChatMessagesProvider>
  )
}

type ChatSessionContentProps = ChatSessionProps

type LocalError = { error: Error; revealDock: boolean }

function EvalCompletionNotifier({
  sessionId,
  requestId,
  onComplete,
}: {
  sessionId: Id<'sessions'>
  requestId: string
  onComplete: (requestId: string) => void
}) {
  const queued = useQuery(api.chat.isCommandQueued, { sessionId, requestId })

  useEffect(() => {
    if (queued !== false) return
    toast.success('Environment refreshes on the next invocation')
    onComplete(requestId)
  }, [onComplete, queued, requestId])

  return null
}

function ChatSessionContent({
  sessionId,
  panelFooter,
  pendingMessage,
  onPendingStarted,
  activeAgentName,
  activeAgentDisplay,
  onInitialPositionSettled,
  width,
  onError,
}: ChatSessionContentProps) {
  const activeSessionId = useActiveSessionId() as Id<'sessions'> | null
  const currentSessionId = activeSessionId ?? (sessionId as Id<'sessions'>)
  const session = useActiveSession() // dprint-ignore
  const fileIndex = useWorkspaceFileIndex(session?._id ?? currentSessionId, true)
  const status = useChatStatus()
  const sendMessage = useSendMessage()
  const abort = useAbortStream()
  const editMessage = useEditMessage()
  const editMessagePart = useEditMessagePart()
  const messageStore = useMessageStore()
  const compact = useCompact()
  const { toggleMode } = useSessionMode(session, currentSessionId)
  const invokeAgent = useMutation(api.chat.invokeAgent)
  const resumeAgentMessage = useMutation(api.chat.resumeAgentMessage)
  const impersonate = useMutation(api.chat.impersonate)
  const timeout = useMutation(api.chat.timeout)
  const autoCompact = useMutation(api.chat.autoCompact)
  const resetContext = useMutation(api.chat.resetContext)
  const resetSessionCache = useMutation(api.chat.resetSessionCache)
  const pendingProcessedRef = useRef<PendingMessage | null>(null)
  const [focusComposerOnMount] = useState(Boolean(pendingMessage))
  const [trackedSessionId, setTrackedSessionId] = useState(currentSessionId)
  const [showShortcuts, setShowShortcuts] = useState(false)
  const [dismissedKeys, setDismissedKeys] = useState(() => new Set<string>()) // dprint-ignore
  const [pendingEvalRequestIds, setPendingEvalRequestIds] = useState<string[]>([])
  const [localError, setLocalError] = useState<LocalError | null>(null)
  if (trackedSessionId !== currentSessionId) {
    setTrackedSessionId(currentSessionId)
    if (showShortcuts) setShowShortcuts(false)
    if (dismissedKeys.size > 0) setDismissedKeys(new Set())
    if (pendingEvalRequestIds.length > 0) setPendingEvalRequestIds([])
    if (localError !== null) setLocalError(null)
  }
  const streamError = useChatError(dismissedKeys)
  const error = localError?.error ?? streamError

  const handleError = useCallback(
    (error: unknown, revealDock = false) => {
      const resolved = error instanceof Error ? error : new Error(String(error))
      setLocalError({ error: resolved, revealDock })
      onError?.(resolved)
    },
    [onError],
  )

  const handleDeleteError = useCallback(
    (error: Error) => handleError(error, true),
    [handleError],
  )

  useEffect(() => {
    if (
      streamError
      && !(streamError instanceof RateLimitError)
      && !(streamError instanceof ChatWarning)
    ) onError?.(streamError)
  }, [streamError, onError])

  const handleEvalComplete = useCallback((completedId: string) => {
    setPendingEvalRequestIds((current) =>
      current.filter((requestId) => requestId !== completedId)
    )
  }, [])

  const handleSubmit = useCallback<SubmitChatMessage>(
    async (msg, onOptimisticSend) => {
      setLocalError(null)
      try {
        return await sendMessage(msg, onOptimisticSend)
      } catch (error) {
        handleError(error)
        throw error
      }
    },
    [sendMessage, handleError],
  )

  const { send, isSending } = useComposerSubmission(session?._id, handleSubmit)

  // EmptyChat creates the session first, then transfers its draft to this send.
  useEffect(() => {
    if (
      !pendingMessage
      || pendingProcessedRef.current === pendingMessage
      || !session
      || session._id !== currentSessionId
    ) return
    if (isSending()) return
    pendingProcessedRef.current = pendingMessage
    void send(pendingMessage, { restoreWhenEmpty: true })
    onPendingStarted()
  }, [
    currentSessionId,
    pendingMessage,
    onPendingStarted,
    send,
    isSending,
    session,
  ])

  const handleAbort = useCallback(() => {
    abort()
    setLocalError(null)
  }, [abort])

  const handleDismissError = useCallback(() => {
    if (localError) {
      setLocalError(null)
      return
    }
    const key = error instanceof ChatWarning || error instanceof ChatError
      ? error.key
      : undefined
    if (key) {
      setDismissedKeys((current) => new Set(current).add(key))
    }
  }, [error, localError])

  const handleRunCommand = useCallback(
    async (name: string, argument: string, silent: boolean) => {
      if (!session) return
      setLocalError(null)
      switch (name) {
        case 'compact':
          await compact(argument).catch(handleError)
          break
        case 'new':
          await resetContext({ sessionId: session._id }).catch(handleError)
          break
        case 'timeout':
          await timeout({ sessionId: session._id, duration: argument }).catch(
            handleError,
          )
          break
        case 'autoCompact':
          await autoCompact({ sessionId: session._id }).catch(handleError)
          break
        case 'plan':
          await toggleMode('plan').catch(handleError)
          break
        case 'resume':
          await resumeAgentMessage({ sessionId: session._id }).catch(
            handleError,
          )
          break
        case 'impersonate':
          await impersonate({
            sessionId: session._id,
            extraInstructions: argument,
          }).catch(handleError)
          break
        case 'system':
        case 'assistant':
          if (argument) {
            await sendMessage(
              {
                content: argument,
                files: [],
                role: name,
                ...(silent && { silent: true }),
              },
            ).catch(handleError)
          }
          break
        case 'eval':
          {
            const requestId = generateId()
            const result = await resetSessionCache({
              sessionId: session._id,
              requestId,
            }).catch((error) => {
              handleError(error)
              return null
            })
            if (!result) break
            if (result.queued) {
              setPendingEvalRequestIds((current) => [...current, requestId])
            } else {
              toast.success('Environment refreshes on the next invocation')
            }
          }
          break
        case 'shortcuts':
          setShowShortcuts(true)
          break
      }
    },
    [
      session,
      compact,
      resetContext,
      timeout,
      autoCompact,
      toggleMode,
      resumeAgentMessage,
      impersonate,
      resetSessionCache,
      sendMessage,
      handleError,
    ],
  )

  const handleContinueAgent = useCallback(() => {
    if (!session) return
    setLocalError(null)
    invokeAgent({ sessionId: session._id }).catch(handleError)
  }, [session, invokeAgent, handleError])

  const handleEdit = useCallback(
    ({ id, content, address, removeReplyQuote }: MessageEditChange) => {
      const finishQuoteRemoval = removeReplyQuote
        ? messageStore.beginReplyQuoteRemoval(id)
        : undefined
      const save = address && content !== undefined
        ? editMessagePart(id, address, content, removeReplyQuote)
        : editMessage(id, content, removeReplyQuote)

      if (finishQuoteRemoval) {
        save.then(
          () => finishQuoteRemoval(true),
          (error) => {
            finishQuoteRemoval(false)
            toastError(error, 'Could not remove reply quote')
          },
        )
      } else {
        save.catch((error) => toastError(error, 'Could not save message edit'))
      }
    },
    [editMessage, editMessagePart, messageStore],
  )

  return (
    <MessageEditProvider sessionId={currentSessionId} onEdit={handleEdit}>
      <ChatSessionView
        panelFooter={panelFooter}
        dockWidth={`min(95%, ${width ?? '800px'} - var(--spacing)*36)`}
        topPadding={useNavPadding()}
        status={status}
        error={error}
        revealError={localError?.revealDock}
        onSubmit={handleSubmit}
        onStop={handleAbort}
        onRunCommand={handleRunCommand}
        onContinueAgent={handleContinueAgent}
        hasActiveAgent={Boolean(session?.activeAgentId)}
        activeAgentName={activeAgentName}
        activeAgentDisplay={activeAgentDisplay}
        onInitialPositionSettled={onInitialPositionSettled}
        focusComposerOnMount={focusComposerOnMount}
        onDeleteError={handleDeleteError}
        onDismissError={handleDismissError}
        fileIndex={fileIndex}
      />
      <ShortcutsDialog open={showShortcuts} onOpenChange={setShowShortcuts} />
      {session
        && pendingEvalRequestIds.map((requestId) => (
          <EvalCompletionNotifier
            key={requestId}
            sessionId={session._id}
            requestId={requestId}
            onComplete={handleEvalComplete}
          />
        ))}
    </MessageEditProvider>
  )
}
