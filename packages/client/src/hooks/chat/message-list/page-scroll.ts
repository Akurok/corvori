import type { ScrollDeps } from '@/components/chat/messages/message-list/deps'
import type { WindowSlide } from '@/hooks/chat/message-list/window-slide'
import { useCallback } from 'react'

/** Page Up/Down scrolling that pulls in the next window at the edges. */
export function usePageScroll(deps: ScrollDeps, slide: WindowSlide) {
  const { scroller, metaRef, docScrollRef } = deps
  const { holdPosition, pauseFollow, coordinator } = scroller
  const { loadOlder, loadNewer, slidePendingRef, pendingPageRef } = slide

  const scrollByPage = useCallback(
    (direction: 1 | -1) => {
      const doc = docScrollRef.current
      if (!doc) return
      coordinator.interrupt()

      const max = Math.max(0, doc.scrollHeight - window.innerHeight)
      const atTop = direction === -1 && window.scrollY <= 1
      const atBottom = direction === 1 && window.scrollY >= max - 1
      const m = metaRef.current

      // At a window edge, pull in the next page and keep scrolling into it
      if (atTop && m.canLoadOlder && !m.isLoadingOlder) {
        holdPosition()
        loadOlder()
        if (slidePendingRef.current) pendingPageRef.current = direction
        return
      }
      if (atBottom && m.canLoadNewer && !m.isLoadingNewer) {
        holdPosition()
        loadNewer()
        if (slidePendingRef.current) pendingPageRef.current = direction
        return
      }

      pauseFollow(direction)
      window.scrollBy({ top: window.innerHeight * 0.9 * direction })
    },
    [
      pauseFollow,
      holdPosition,
      loadOlder,
      loadNewer,
      metaRef,
      docScrollRef,
      slidePendingRef,
      pendingPageRef,
      coordinator,
    ],
  )

  return { scrollByPage }
}
