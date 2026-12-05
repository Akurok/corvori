import type { ScrollDeps } from '@/components/chat/messages/message-list/deps'
import { useCallback, useLayoutEffect, useRef } from 'react'

import { type MessagePagesOptions, useMessagePages } from './message-pages'
import { useWindowPosition } from './window-position'

type WindowSlideOptions = Omit<
  MessagePagesOptions,
  'coordinator' | 'onStart' | 'onCancel'
>

/** Loads bounded pages while preserving visible content throughout the operation. */
export function useWindowSlide(
  deps: ScrollDeps,
  options: WindowSlideOptions,
) {
  const { coordinator } = deps.scroller
  const position = useWindowPosition(deps)
  const { start, finish, cancel, slidePendingRef, positioningDirection } =
    position
  const { load, direction } = useMessagePages({
    ...options,
    coordinator,
    onStart: start,
    onCancel: cancel,
  })

  const loadOlder = useCallback(() => load('older'), [load])
  const loadNewer = useCallback(() => load('newer'), [load])

  const previousDirection = useRef(direction)
  useLayoutEffect(() => {
    const completed = previousDirection.current !== null && direction === null
    previousDirection.current = direction
    if (completed && slidePendingRef.current) finish()
  }, [direction, slidePendingRef, finish])

  return {
    loadOlder,
    loadNewer,
    pendingPageRef: position.pendingPageRef,
    anchors: position.anchors,
    isPositioning: position.isPositioning,
    isLoadingOlder: options.meta.isLoadingOlder || direction === 'older'
      || positioningDirection === 'older',
    isLoadingNewer: options.meta.isLoadingNewer || direction === 'newer'
      || positioningDirection === 'newer',
  }
}

export type WindowSlide = ReturnType<typeof useWindowSlide>
