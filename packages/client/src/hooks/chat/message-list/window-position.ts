import type { ScrollDeps } from '@/components/chat/messages/message-list/deps'
import { getNavPaddingPx } from '@/hooks/nav-padding'
import type { PageDirection } from '@/lib/chat/page-content'
import {
  type WindowScrollAnchor,
  captureWindowScrollAnchor,
  resolveWindowScrollAnchor,
  scrollAnchorElement,
} from '@/lib/chat/window-scroll-anchor'
import { scrollDebug } from '@/lib/scroll-debug'
import { trackUntilSettled } from '@/lib/scroll-settle'
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react'

type WindowPosition = {
  direction: PageDirection
  anchors: WindowScrollAnchor
}

/** Compensates page layout changes before paint, including virtualizer measurements. */
function watchLayout(root: HTMLElement, compensate: () => number | null) {
  let raf = 0
  const tick = () => {
    compensate()
    raf = requestAnimationFrame(tick)
  }
  const resize = new ResizeObserver(() => compensate())
  resize.observe(root)
  const mutations = new MutationObserver(() => compensate())
  mutations.observe(root, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ['style'],
  })
  raf = requestAnimationFrame(tick)
  return () => {
    cancelAnimationFrame(raf)
    resize.disconnect()
    mutations.disconnect()
  }
}

/** Holds the same visible content throughout a bounded pagination operation. */
export function useWindowPosition({
  scroller,
  virtuaRef,
  rowsRef,
  docScrollRef,
  topPadding,
}: ScrollDeps) {
  const { coordinator, holdPosition, setShiftInProgress } = scroller
  const anchorRef = useRef<WindowScrollAnchor | null>(null)
  const currentRef = useRef<() => boolean>(() => false)
  const watchRef = useRef<(() => void) | null>(null)
  const settleRef = useRef<(() => void) | null>(null)
  const pageShiftRef = useRef(0)
  const slidePendingRef = useRef(false)
  const pendingPageRef = useRef<1 | -1 | null>(null)
  const [position, setPosition] = useState<WindowPosition | null>(null)

  const stop = useCallback(() => {
    watchRef.current?.()
    settleRef.current?.()
    watchRef.current = settleRef.current = null
    anchorRef.current = null
    slidePendingRef.current = false
    pendingPageRef.current = null
  }, [])

  const cancel = useCallback(() => {
    stop()
    setPosition(null)
  }, [stop])

  const compensate = useCallback((): number | null => {
    const anchors = anchorRef.current
    if (!anchors) return 0
    if (!currentRef.current()) return 0

    const retained = resolveWindowScrollAnchor(anchors, rowsRef.current)
    if (!retained) return anchors.length ? null : 0
    const { index } = retained
    const row = rowsRef.current[index]
    if (!row) return null

    const top = retained.top - pageShiftRef.current

    const item = document.querySelector<HTMLElement>(
      `[data-row-key="${CSS.escape(row.key)}"]`,
    )
    if (!item) {
      virtuaRef.current?.scrollToIndex(index, { align: 'start', offset: -top })
      return null
    }

    const node = scrollAnchorElement(item)
    const requestedY = window.scrollY + node.getBoundingClientRect().top - top
    const maxY = Math.max(0, document.documentElement.scrollHeight - window.innerHeight) // prettier-ignore
    const targetY = Math.max(0, Math.min(requestedY, maxY))
    const delta = targetY - window.scrollY
    if (Math.abs(delta) > 1) window.scrollTo({ top: targetY })

    return targetY - window.scrollY
  }, [rowsRef, virtuaRef])

  const start = useCallback(
    (direction: PageDirection) => {
      stop()
      const container = docScrollRef.current
      if (!container) return
      coordinator.interrupt()
      holdPosition()
      currentRef.current = coordinator.checkpoint()
      const anchors = captureWindowScrollAnchor(
        container,
        rowsRef.current,
        getNavPaddingPx(topPadding),
        window.innerHeight,
      )
      anchorRef.current = anchors
      pageShiftRef.current = 0
      scrollDebug('position.start', () => ({
        direction,
        anchors: anchorRef.current?.map(({ row, top }) => ({
          key: row.key,
          kind: row.kind,
          top,
        })),
      }))
      slidePendingRef.current = true
      setPosition({ direction, anchors })
      setShiftInProgress(true)
      watchRef.current = watchLayout(container, compensate)
    },
    [
      stop,
      docScrollRef,
      coordinator,
      holdPosition,
      rowsRef,
      topPadding,
      setShiftInProgress,
      compensate,
    ],
  )

  const finish = useCallback(() => {
    slidePendingRef.current = false
    const page = pendingPageRef.current
    pendingPageRef.current = null
    pageShiftRef.current = page ? window.innerHeight * 0.9 * page : 0
    compensate()
    settleRef.current?.()
    settleRef.current = trackUntilSettled(compensate, {
      onDone: () => {
        scrollDebug('position.done', () => {
          const retained = resolveWindowScrollAnchor(
            anchorRef.current ?? [],
            rowsRef.current,
          )
          return {
            rowKey: rowsRef.current[retained?.index ?? 0]?.key,
            fallback: !retained,
            pageShift: pageShiftRef.current,
          }
        })
        watchRef.current?.()
        watchRef.current = null
        anchorRef.current = null
        setPosition(null)
      },
    })
  }, [compensate, rowsRef])

  // React commits and virtualizer remeasurements both need compensation.
  useLayoutEffect(() => {
    compensate()
  })
  useEffect(() => stop, [stop])

  return {
    start,
    finish,
    cancel,
    slidePendingRef,
    pendingPageRef,
    anchors: position?.anchors,
    isPositioning: position !== null,
    positioningDirection: position?.direction,
  }
}
