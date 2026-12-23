import { cn } from '@/lib/utils'
import { type ComponentProps, type RefObject, useLayoutEffect, useRef } from 'react'

import { OverlayScrollbar } from './overlay-scrollbar'

const SCROLL_FADE_HEIGHT = 40

type OverlayScrollAreaProps = ComponentProps<'div'> & {
  ref?: RefObject<HTMLDivElement | null>
  contentClassName?: string
  /** Softly fades the bottom edge while more scrollable content sits below. */
  fadeBottom?: boolean
}

/** Keeps native scrolling and draws the scrollbar over the viewport. */
export function OverlayScrollArea({
  ref,
  className,
  contentClassName,
  fadeBottom = false,
  children,
  ...props
}: OverlayScrollAreaProps) {
  const localRef = useRef<HTMLDivElement>(null)
  const viewportRef = ref ?? localRef
  const contentRef = useRef<HTMLDivElement>(null)

  useScrollFadeBottom(fadeBottom, viewportRef, contentRef)

  return (
    <div
      ref={viewportRef}
      className={cn(
        'no-scrollbar min-h-0 overflow-x-hidden overflow-y-auto',
        fadeBottom && 'data-[fade-bottom=true]:mask-fade-b',
        className,
      )}
      {...props}
    >
      <OverlayScrollbar element={{ viewportRef, contentRef }} />
      <div ref={contentRef} className={cn('flow-root', contentClassName)}>
        {children}
      </div>
    </div>
  )
}

/** Scales the bottom mask height down to 0 as scroll reaches the end. */
function useScrollFadeBottom(
  enabled: boolean,
  viewportRef: RefObject<HTMLDivElement | null>,
  contentRef: RefObject<HTMLDivElement | null>,
) {
  useLayoutEffect(() => {
    const viewport = viewportRef.current
    if (!enabled || !viewport) return

    const update = () => {
      const remaining = viewport.scrollHeight - viewport.scrollTop - viewport.clientHeight
      const size = Math.min(SCROLL_FADE_HEIGHT, Math.max(0, Math.round(remaining)))
      if (size <= 0) {
        viewport.style.removeProperty('--scroll-fade-bottom')
        delete viewport.dataset.fadeBottom
      } else {
        viewport.style.setProperty('--scroll-fade-bottom', `${size}px`)
        viewport.dataset.fadeBottom = 'true'
      }
    }

    update()
    viewport.addEventListener('scroll', update, { passive: true })

    const observer = new ResizeObserver(update)
    observer.observe(viewport)
    if (contentRef.current) observer.observe(contentRef.current)

    return () => {
      viewport.removeEventListener('scroll', update)
      observer.disconnect()
      viewport.style.removeProperty('--scroll-fade-bottom')
      delete viewport.dataset.fadeBottom
    }
  }, [enabled, viewportRef, contentRef])
}
