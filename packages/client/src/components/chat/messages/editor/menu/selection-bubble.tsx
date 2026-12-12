import { cn, isTouchDevice } from '@/lib/utils'
import { useLayoutEffect, useRef, useState } from 'react'

const TOOLBAR_HEIGHT = 40
const TOOLBAR_GAP = 8
const VIEWPORT_PADDING = 8

type Props = React.ComponentProps<'div'> & {
  rect: DOMRect
  interactive?: boolean
}

/** Positions selection controls inside the visible viewport, including touch keyboards. */
export function SelectionBubble({
  children,
  rect,
  interactive = true,
  className,
  style,
  ...props
}: Props) {
  const menuRef = useRef<HTMLDivElement>(null)
  const [size, setSize] = useState({ width: 0, height: TOOLBAR_HEIGHT })
  const viewport = getViewportBounds()

  useLayoutEffect(() => {
    const menu = menuRef.current
    if (!menu) return

    function updateSize() {
      const next = menu!.getBoundingClientRect()
      setSize({ width: next.width, height: next.height })
    }

    updateSize()

    const observer = new ResizeObserver(updateSize)
    observer.observe(menu)
    return () => observer.disconnect()
  }, [])

  const showBelow = rect.top - size.height - TOOLBAR_GAP < viewport.top + VIEWPORT_PADDING
    && rect.bottom + size.height + TOOLBAR_GAP + VIEWPORT_PADDING <= viewport.bottom

  const floatingTop = showBelow
    ? rect.bottom + TOOLBAR_GAP
    : Math.max(VIEWPORT_PADDING, rect.top - size.height - TOOLBAR_GAP)

  const touch = isTouchDevice()
  // On touch the toolbar is pinned to the top below the navbars
  const touchTop = Math.max(
    getMobileNavBottom() + TOOLBAR_GAP,
    viewport.top + VIEWPORT_PADDING,
  )
  const top = touch ? touchTop : floatingTop

  const centeredX = touch
    ? viewport.left + viewport.width / 2
    : rect.left + rect.width / 2

  const minLeft = viewport.left + VIEWPORT_PADDING

  const maxLeft = viewport.left
    + viewport.width
    - VIEWPORT_PADDING
    - Math.min(size.width, viewport.width - VIEWPORT_PADDING * 2)

  const left = clamp(centeredX - size.width / 2, minLeft, maxLeft)

  const maxWidth = Math.max(0, viewport.width - VIEWPORT_PADDING * 2)

  return (
    <div
      ref={mergeRefs(menuRef, props.ref)}
      style={{
        position: 'fixed',
        top,
        left,
        width: 'max-content',
        maxWidth,
        pointerEvents: 'none',
        zIndex: 50,
        ...style,
      }}
      className={cn(
        interactive
          ? '[&_button]:pointer-events-auto'
          : '[&_button]:pointer-events-none',
        className,
      )}
      {...withoutRef(props)}
    >
      {children}
    </div>
  )
}

function clamp(value: number, min: number, max: number) {
  if (max < min) return min
  return Math.min(Math.max(value, min), max)
}

/** Bottom edge of the floating mobile nav pills, or 0 when none are mounted. */
function getMobileNavBottom(): number {
  let bottom = 0
  for (const el of document.querySelectorAll(
    '[data-slot="mobile-nav-toggle"]',
  )) {
    const rect = el.getBoundingClientRect()
    if (rect.height > 0) bottom = Math.max(bottom, rect.bottom)
  }
  return bottom
}

function getViewportBounds() {
  const visualViewport = window.visualViewport
  const left = visualViewport?.offsetLeft ?? 0
  const top = visualViewport?.offsetTop ?? 0
  const width = visualViewport?.width ?? window.innerWidth
  const height = visualViewport?.height ?? window.innerHeight

  return {
    bottom: top + height,
    height,
    left,
    top,
    width,
  }
}

function mergeRefs<T>(
  ...refs: Array<React.Ref<T> | undefined>
): React.RefCallback<T> {
  return (value) => {
    for (const ref of refs) {
      if (!ref) continue
      if (typeof ref === 'function') {
        ref(value)
      } else {
        ref.current = value
      }
    }
  }
}

function withoutRef<T extends { ref?: React.Ref<unknown> }>(props: T) {
  const { ref: _ref, ...rest } = props
  return rest
}
