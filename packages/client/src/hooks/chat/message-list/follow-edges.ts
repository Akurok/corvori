import type { ScrollDeps } from '@/components/chat/messages/message-list/deps'
import type { MessageRow } from '@/lib/chat/rows'
import { isOngoingStream } from '@/lib/chat/stream'
import type { ScrollOperation } from '@/lib/scroll-coordinator'
import type { ScrollLayoutAnchor } from '@/lib/scroll-layout'
import { trackUntilSettled } from '@/lib/scroll-settle'
import type { ChatStatus } from 'ai'
import { useCallback, useEffect, useRef } from 'react'

type FollowEdgesOptions = {
  returnToLatest: () => void
  returnToOldest: () => void
  status: ChatStatus
  isAtLiveTail: boolean
  rows: readonly MessageRow[]
  setFollowOverride: (value: boolean) => void
}

/** Reloads and settles at either edge of the conversation (head/tail). */
export function useFollowEdges(
  deps: ScrollDeps,
  {
    returnToLatest,
    returnToOldest,
    status,
    isAtLiveTail,
    rows,
    setFollowOverride,
  }: FollowEdgesOptions,
) {
  const { scroller, metaRef, docScrollRef } = deps
  const {
    scrollToBottom,
    scrollToTop,
    holdPosition,
    coordinator,
    unlockScroll,
  } = scroller
  const operationRef = useRef<ScrollOperation | null>(null)
  const pendingBottomRef = useRef(false)

  const bottomSettleRef = useRef<(() => void) | null>(null)
  // Scroll until sitting at the very bottom
  const settleToBottom = useCallback(() => {
    const operation = operationRef.current
    if (!operation?.isCurrent()) return
    bottomSettleRef.current?.()
    let cancelled = false
    const cancel = trackUntilSettled(
      () => {
        if (!operation.isCurrent()) return 0
        const doc = docScrollRef.current
        if (!doc) return null
        const distance = doc.scrollHeight - window.scrollY - window.innerHeight
        if (distance > 1) scrollToBottom(true)
        return distance
      },
      {
        pending: () =>
          pendingBottomRef.current ||
          metaRef.current.isLoadingNewer ||
          coordinator.layoutPending,
        onDone: () => {
          if (cancelled) return
          if (operation.isCurrent() && metaRef.current.isAtLiveTail) {
            operation.finish()
            unlockScroll(true)
          }
        },
      },
    )
    bottomSettleRef.current = () => {
      cancelled = true
      cancel()
    }
  }, [scrollToBottom, docScrollRef, metaRef, unlockScroll, coordinator])
  useEffect(() => () => bottomSettleRef.current?.(), [])

  const topSettleRef = useRef<(() => void) | null>(null)
  const settleToTop = useCallback(() => {
    const operation = operationRef.current
    if (!operation?.isCurrent()) return
    topSettleRef.current = trackUntilSettled(
      () => {
        if (!operation.isCurrent()) return 0
        if (window.scrollY > 0) scrollToTop()
        return window.scrollY
      },
      {
        pending: () =>
          metaRef.current.canLoadOlder
          || metaRef.current.isLoadingOlder
          || coordinator.layoutPending,
        onDone: () => {
          if (!operation.isCurrent()) return
          operation.finish()
          holdPosition()
        },
      },
    )
  }, [scrollToTop, coordinator, holdPosition, metaRef])
  useEffect(() => () => topSettleRef.current?.(), [])

  const beginNavigation = useCallback(
    (edge: ScrollLayoutAnchor) => {
      const operation = coordinator.begin('navigate', { edge })
      operationRef.current = operation
      operation?.onCancel(() => {
        bottomSettleRef.current?.()
        topSettleRef.current?.()
        pendingBottomRef.current = false
      })
    },
    [coordinator],
  )

  const followToBottom = useCallback(() => {
    beginNavigation('bottom')
    scrollToBottom(true)
    setFollowOverride(isOngoingStream(status))
    const atLiveTail = metaRef.current.isAtLiveTail
    if (!atLiveTail) {
      pendingBottomRef.current = true
      returnToLatest()
    }
    settleToBottom()
  }, [
    settleToBottom,
    status,
    returnToLatest,
    setFollowOverride,
    metaRef,
    beginNavigation,
    scrollToBottom,
  ])

  // Ensure the list is at the very bottom when the live tail reloads
  useEffect(() => {
    if (!pendingBottomRef.current || !isAtLiveTail) return
    pendingBottomRef.current = false
    settleToBottom()
  }, [isAtLiveTail, rows, settleToBottom])

  // Reload the oldest page if needed, then scroll to the very top
  const followToTop = useCallback(() => {
    beginNavigation('top')
    scrollToTop()
    if (metaRef.current.canLoadOlder) returnToOldest()
    settleToTop()
  }, [settleToTop, scrollToTop, returnToOldest, metaRef, beginNavigation])

  return { followToBottom, followToTop }
}
