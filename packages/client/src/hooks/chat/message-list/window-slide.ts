import type { ScrollDeps } from '@/components/chat/messages/message-list/deps'
import { useCallback, useLayoutEffect, useRef } from 'react'

import { type OlderPagesOptions, useOlderMessagePages } from './older-pages'
import { useWindowPosition } from './window-position'

type WindowSlideOptions = {
  extendOlder: OlderPagesOptions['extendOlder']
  extendNewer: () => boolean
  older: Omit<OlderPagesOptions, 'extendOlder' | 'coordinator' | 'onCancel'>
}

/** Loads bounded pages while preserving visible content throughout the operation. */
export function useWindowSlide(
  deps: ScrollDeps,
  { extendOlder, extendNewer, older: olderOptions }: WindowSlideOptions,
) {
  const {
    metaRef,
    scroller: { coordinator },
  } = deps
  const position = useWindowPosition(deps)
  const { start, finish, cancel: cancelPosition, slidePendingRef } = position
  const {
    loadOlder: requestOlder,
    cancel: cancelOlder,
    isLoadingOlder: olderLoading,
  } = useOlderMessagePages({
    ...olderOptions,
    extendOlder,
    coordinator,
    onCancel: cancelPosition,
  })

  const loadOlder = useCallback(() => {
    const meta = metaRef.current
    if (!meta.canLoadOlder || meta.isLoadingOlder || meta.isLoadingNewer) return
    if (requestOlder()) start('older')
  }, [metaRef, requestOlder, start])

  const loadNewer = useCallback(() => {
    const meta = metaRef.current
    if (!meta.canLoadNewer || meta.isLoadingNewer) return
    cancelOlder()
    if (extendNewer()) start('newer')
  }, [metaRef, cancelOlder, extendNewer, start])

  const { isLoadingNewer } = olderOptions.meta
  const prevNewerRef = useRef(isLoadingNewer)
  const prevOlderRef = useRef(olderLoading)
  useLayoutEffect(() => {
    const wasNewer = prevNewerRef.current
    const wasOlder = prevOlderRef.current
    prevNewerRef.current = isLoadingNewer
    prevOlderRef.current = olderLoading
    const completed =
      (wasOlder && !olderLoading) || (wasNewer && !isLoadingNewer)
    if (completed && !olderLoading && slidePendingRef.current) finish()
  }, [isLoadingNewer, olderLoading, slidePendingRef, finish])

  return {
    loadOlder,
    loadNewer,
    slidePendingRef,
    pendingPageRef: position.pendingPageRef,
    anchors: position.anchors,
    isPositioning: position.isPositioning,
    isLoadingOlder:
      olderLoading ||
      olderOptions.meta.isLoadingOlder ||
      position.isPositioningOlder,
  }
}

export type WindowSlide = ReturnType<typeof useWindowSlide>
