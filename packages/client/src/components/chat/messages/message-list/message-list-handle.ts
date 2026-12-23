import type { ScrollSnapshot } from '@/hooks/chat/message-list/scroll-persistence'
import type { SeekTargetOptions } from '@/hooks/chat/message-list/seek'
import { type Ref, useImperativeHandle } from 'react'

export type MessageListHandle = {
  /** Returns to the live tail (loading it if needed) and scrolls to the bottom. */
  followToBottom: () => void
  /** Returns to the conversation start (loading it if needed) and scrolls to the top. */
  followToTop: () => void
  /** Reveals a sent message according to the active scroll mode. */
  revealSentMessage: (id: string) => void
  /** Reveals an optimistic send and returns a cleanup that reports whether it ran. */
  trackPendingSend: (id: string) => () => boolean
  lockScroll: () => void
  scrollByPage: (direction: 1 | -1) => void
  /** Opens and reveals a note when it is hidden in a collapsed group. */
  revealCollapsedNote: (id: string) => void
  capturePosition: () => ScrollSnapshot | undefined
  restoreHistoryPosition: (
    position: ScrollSnapshot,
    signal: AbortSignal,
  ) => void
  /** Scrolls to a message, requesting an anchored window when needed. */
  requestScrollToMessage: (
    id: string,
    creationTime?: number,
    segmentIndex?: number,
    options?: SeekTargetOptions,
  ) => void
}

export function useMessageListHandle(
  ref: Ref<MessageListHandle> | undefined,
  actions: MessageListHandle,
  onNavigate?: () => void,
) {
  const {
    followToBottom,
    followToTop,
    revealSentMessage,
    trackPendingSend,
    lockScroll,
    scrollByPage,
    revealCollapsedNote,
    capturePosition,
    restoreHistoryPosition,
    requestScrollToMessage,
  } = actions

  useImperativeHandle(ref, () => {
    const navigate =
      <Args extends unknown[]>(action: (...args: Args) => void) =>
      (...args: Args) => {
        onNavigate?.()
        action(...args)
      }
    return {
      followToBottom: navigate(followToBottom),
      followToTop: navigate(followToTop),
      revealSentMessage,
      trackPendingSend,
      lockScroll,
      scrollByPage: navigate(scrollByPage),
      revealCollapsedNote: navigate(revealCollapsedNote),
      capturePosition,
      restoreHistoryPosition: navigate(restoreHistoryPosition),
      requestScrollToMessage: navigate(requestScrollToMessage),
    }
  }, [
    followToBottom,
    followToTop,
    revealSentMessage,
    trackPendingSend,
    lockScroll,
    scrollByPage,
    revealCollapsedNote,
    capturePosition,
    restoreHistoryPosition,
    requestScrollToMessage,
    onNavigate,
  ])
}
