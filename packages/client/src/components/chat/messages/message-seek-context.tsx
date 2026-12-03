import type { ScrollSnapshot } from '@/hooks/chat/message-list/scroll-persistence'
import { createOptionalContext } from '@/hooks/context'
import { hasMessageTarget, messagePath, type MessageTarget, readMessageTarget, searchWithoutMessageTarget } from '@/lib/chat/message-path'
import { arrivedByTraversal, navigationKey } from '@/lib/navigation'
import { type RefObject, useCallback, useEffect, useRef, useState } from 'react'
import { useLocation } from 'wouter'
import { useLocationProperty } from 'wouter/use-browser-location'

import { highlightTargetForRow, useMessageHighlight } from './message-highlight-context'
import type { MessageListHandle } from './message-list/message-list'

export type TranscriptHandle = Pick<
  MessageListHandle,
  | 'capturePosition'
  | 'restoreHistoryPosition'
  | 'requestScrollToMessage'
  | 'followToBottom'
>
type ListRef = RefObject<TranscriptHandle | null>

type HistoryPosition = {
  sessionId: string
  position: ScrollSnapshot
}

type JumpToMessage = (target: MessageTarget) => void

// dprint-ignore
const [MessageSeekContext, useMessageSeek] = createOptionalContext<JumpToMessage>()
export { useMessageSeek }

function readRouteTarget() {
  const params = new URLSearchParams(location.search)
  if (!hasMessageTarget(params)) return ''
  return JSON.stringify(readMessageTarget(params))
}

function urlWithoutTarget() {
  const search = searchWithoutMessageTarget(location.search)
  return location.pathname + (search ? '?' + search : '') + location.hash
}

function saveOrigin(sessionId: string, position: ScrollSnapshot | undefined) {
  const previous = history.state?.corvoriTranscript
  if (!position && !previous) return
  history.replaceState(
    {
      ...history.state,
      corvoriTranscript: position ? { sessionId, position } : undefined,
    },
    '',
  )
}

export function MessageSeekProvider({
  messageListRef,
  sessionId,
  children,
}: {
  messageListRef: ListRef
  sessionId: string | null
  children: React.ReactNode
}) {
  const [, navigate] = useLocation()
  const [replay, setReplay] = useState(0)
  const jump = useCallback<JumpToMessage>(
    (target) => {
      if (!sessionId) return
      const href = messagePath(sessionId, location.search, target)
      if (href === location.pathname + location.search + location.hash) {
        setReplay((current) => current + 1)
        return
      }
      saveOrigin(sessionId, messageListRef.current?.capturePosition())
      navigate(href)
    },
    [messageListRef, navigate, sessionId],
  )

  return (
    <MessageSeekContext.Provider value={jump}>
      <TranscriptDestination
        messageListRef={messageListRef}
        sessionId={sessionId}
        replay={replay}
      />
      {children}
    </MessageSeekContext.Provider>
  )
}

function TranscriptDestination({
  messageListRef,
  replay,
  sessionId,
}: {
  messageListRef: ListRef
  replay: number
  sessionId: string | null
}) {
  const key = useLocationProperty(navigationKey, () => '')
  const targetKey = useLocationProperty(readRouteTarget, () => '')
  const [, navigate] = useLocation()
  const setHighlight = useMessageHighlight()?.setTarget

  const previousReplay = useRef(replay)
  useEffect(() => {
    const repeating = previousReplay.current !== replay
    previousReplay.current = replay
    const list = messageListRef.current
    if (!list || !sessionId) return
    const saved: HistoryPosition | undefined = history.state?.corvoriTranscript
    const controller = new AbortController()
    const restoreOrigin = !repeating && (!targetKey || arrivedByTraversal())
    if (saved?.sessionId === sessionId && restoreOrigin) {
      setHighlight?.(null)
      list.restoreHistoryPosition(saved.position, controller.signal)
      return () => controller.abort()
    }
    if (!targetKey) {
      setHighlight?.(null)
      return
    }

    const target: MessageTarget | null = JSON.parse(targetKey)
    if (!target) {
      navigate(urlWithoutTarget(), { replace: true })
      return
    }

    seekFromUrl(list, target, controller.signal, {
      setHighlight,
      clearTarget: () => navigate(urlWithoutTarget(), { replace: true }),
    })
    return () => controller.abort()
  }, [
    key,
    messageListRef,
    navigate,
    replay,
    sessionId,
    setHighlight,
    targetKey,
  ])

  return null
}

type SeekCallbacks = {
  setHighlight?: NonNullable<
    ReturnType<typeof useMessageHighlight>
  >['setTarget']
  clearTarget: () => void
}

function seekFromUrl(
  list: TranscriptHandle,
  target: MessageTarget,
  signal: AbortSignal,
  { setHighlight, clearTarget }: SeekCallbacks,
) {
  const { messageId, segmentIndex, part, toolCallId } = target
  list.requestScrollToMessage(messageId, undefined, segmentIndex, {
    anchorById: true,
    signal,
    part,
    toolCallId,
    onLocated: (row) => setHighlight?.(highlightTargetForRow(messageId, row)),
    onNotFound: (missing) => {
      if (missing !== 'message' && segmentIndex !== undefined) {
        seekFromUrl(list, { messageId }, signal, { setHighlight, clearTarget })
        return
      }
      list.followToBottom()
      clearTarget()
    },
  })
}
