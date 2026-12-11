import { Accordion } from '@/components/ui/accordion'
import { CopyButton } from '@/components/ui/copy-button'
import { useCollapsible } from '@/hooks/chat/collapsible'
import { cn } from '@/lib/utils'
import { AlertCircleIcon } from '@/components/ui/icons'
import { type KeyboardEvent, useLayoutEffect, useRef, useState } from 'react'

import { useGrowOnly } from './grow-only'
import { useMessageList, usePendingMessageLayout } from './message-list/message-list-context'

export type ErrorBlockProps = {
  error: string
  messageId?: string
  storageKey?: string
  className?: string
}

/** Renders an error bar that elides to one line and expands in place. */
export function ErrorBlock({
  error,
  messageId,
  storageKey,
  className,
}: ErrorBlockProps) {
  const key = storageKey ?? (messageId ? `${messageId}:error` : undefined)
  const [open, setOpen] = useCollapsible(key)
  const [clamped, setClamped] = useState(!open)
  const clipRef = useRef<HTMLDivElement>(null)
  const textRef = useRef<HTMLDivElement>(null)
  const messageList = useMessageList()
  const displayError = error.trim() || error

  if (open && clamped) setClamped(false)

  const overflows = useTextOverflow(textRef, clamped, displayError)
  const animating = useErrorAnimation({
    open,
    clamped,
    setClamped,
    clipRef,
    textRef,
  })
  const interactive = overflows || open

  function toggle() {
    if (!interactive) return
    messageList?.onLayoutChange()
    setOpen(!open)
  }

  function handleKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key !== 'Enter' && event.key !== ' ') return
    event.preventDefault()
    toggle()
  }

  return (
    <div
      data-slot='error-block'
      data-open={open ? 'true' : 'false'}
      role='alert'
      className={className}
    >
      <div
        data-slot='error-surface'
        className={cn(
          'group/error border-destructive/20 bg-destructive/10 relative isolate flex w-full min-w-32 items-start overflow-hidden rounded-2xl border transition-colors',
          interactive
            && 'hover:bg-destructive/20 has-[>[data-slot=error-toggle]:focus-visible]:ring-destructive/50 has-[>[data-slot=error-toggle]:focus-visible]:ring-1 has-[>[data-slot=error-toggle]:focus-visible]:ring-inset',
        )}
      >
        <div
          data-slot='error-toggle'
          role={interactive ? 'button' : undefined}
          tabIndex={interactive ? 0 : undefined}
          aria-expanded={interactive ? open : undefined}
          onClick={interactive ? toggle : undefined}
          onKeyDown={interactive ? handleKeyDown : undefined}
          className={cn(
            'group/toggle flex min-w-0 flex-1 items-start gap-1 py-2 pr-1 pl-3.5 text-left outline-none',
            interactive ? 'cursor-pointer' : 'cursor-default',
          )}
        >
          <AlertCircleIcon
            aria-hidden
            className='text-destructive mt-0.75 mr-1 size-3.5 shrink-0'
          />
          <div ref={clipRef} className='min-w-0 flex-1 overflow-hidden'>
            <div
              ref={textRef}
              className={cn(
                'text-destructive text-xs leading-5 select-none',
                clamped ? 'truncate' : 'max-h-96 wrap-anywhere whitespace-pre-wrap',
                !clamped && (open && !animating ? 'overflow-y-auto' : 'overflow-hidden'),
              )}
            >
              {displayError}
            </div>
          </div>
          {interactive && (
            <Accordion.Icon
              aria-hidden
              isExpanded={open}
              className={cn(
                'text-destructive/70 mt-[3px] size-3.5 shrink-0 transition-[opacity,rotate] duration-150 ease-out',
                !open
                  && 'group-hover/error:opacity-100 group-focus-visible/toggle:opacity-100 [@media(hover:hover)]:opacity-0',
              )}
            />
          )}
        </div>
        <CopyButton
          value={displayError}
          variant='plain'
          tooltip='Copy error'
          aria-label='Copy error'
          className='text-destructive/70 hover:bg-destructive/20 hover:text-destructive focus-visible:ring-destructive/50 my-1.5 mr-2 size-6 shrink-0 cursor-pointer [&_svg]:size-3.5!'
        />
      </div>
    </div>
  )
}

/** Measures whether the error message exceeds a single visible line. */
function useTextOverflow(
  textRef: React.RefObject<HTMLDivElement | null>,
  clamped: boolean,
  error: string,
) {
  const [overflows, setOverflows] = useState(false)

  useLayoutEffect(() => {
    const el = textRef.current
    if (!el) return

    const measure = () => {
      if (clamped) {
        setOverflows(
          el.scrollWidth > el.clientWidth + 1 || error.includes('\n'),
        )
        return
      }
      setOverflows(el.scrollHeight > singleLineHeight(el) + 2)
    }

    measure()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(measure)
    observer.observe(el)
    return () => observer.disconnect()
  }, [textRef, clamped, error])

  return overflows
}

type ErrorAnimationOptions = {
  open: boolean
  clamped: boolean
  setClamped: (clamped: boolean) => void
  clipRef: React.RefObject<HTMLDivElement | null>
  textRef: React.RefObject<HTMLDivElement | null>
}

type PendingCollapse = {
  animation: Animation
  finishShrink?: () => void
}

/** Animates height symmetrically on expand and collapse without GrowOnly snap. */
function useErrorAnimation({
  open,
  clamped,
  setClamped,
  clipRef,
  textRef,
}: ErrorAnimationOptions) {
  const [animating, setAnimating] = useState(false)
  const prevOpenRef = useRef(open)
  const activeAnimationRef = useRef<Animation | null>(null)
  const pendingCollapseRef = useRef<PendingCollapse | null>(null)
  const beginShrink = useGrowOnly()?.beginShrink
  const trackPendingLayout = useMessageList()?.trackPendingLayout

  usePendingMessageLayout(animating)

  // Release the collapsed hold only after single-line truncation has committed.
  useLayoutEffect(() => {
    if (!clamped || !pendingCollapseRef.current) return
    const { animation, finishShrink } = pendingCollapseRef.current
    pendingCollapseRef.current = null
    animation.cancel()
    if (activeAnimationRef.current === animation) {
      activeAnimationRef.current = null
    }
    finishShrink?.()
  }, [clamped])

  useLayoutEffect(() => {
    if (prevOpenRef.current === open) return
    prevOpenRef.current = open

    const clip = clipRef.current
    const text = textRef.current
    if (!clip || !text) {
      if (!open) setClamped(true)
      return
    }

    const fromHeight = readStartHeight(clip, text, open, activeAnimationRef.current)
    cancelActiveAnimation(activeAnimationRef, pendingCollapseRef)

    if (!open) text.scrollTop = 0

    const targetHeight = open
      ? clip.getBoundingClientRect().height
      : singleLineHeight(text)

    if (shouldSkipAnimation(clip, fromHeight, targetHeight)) {
      setAnimating(false)
      if (!open) setClamped(true)
      return
    }

    const finishShrink = open ? undefined : beginShrink?.()
    const finishOpen = open ? trackPendingLayout?.() : undefined
    let cancelled = false

    setAnimating(true)
    const animation = animateHeight(clip, fromHeight, targetHeight)
    activeAnimationRef.current = animation

    void animation.finished.then(
      () => {
        if (cancelled) return
        setAnimating(false)
        finishOpen?.()
        if (open) {
          animation.cancel()
          if (activeAnimationRef.current === animation) {
            activeAnimationRef.current = null
          }
          return
        }
        // Keep fill: 'forwards' active until clamped=true commits to the DOM.
        pendingCollapseRef.current = { animation, finishShrink }
        setClamped(true)
      },
      () => {},
    )

    return () => {
      cancelled = true
      finishOpen?.()
      if (pendingCollapseRef.current?.animation !== animation) {
        finishShrink?.()
      }
    }
  }, [open, setClamped, clipRef, textRef, beginShrink, trackPendingLayout])

  // Cancel any remaining animation or shrink hold on unmount.
  useLayoutEffect(
    () => () => cancelActiveAnimation(activeAnimationRef, pendingCollapseRef),
    [],
  )

  return animating
}

function readStartHeight(
  clip: HTMLElement,
  text: HTMLElement,
  open: boolean,
  activeAnimation: Animation | null,
) {
  if (activeAnimation || !open) return clip.getBoundingClientRect().height
  return singleLineHeight(text)
}

function cancelActiveAnimation(
  activeRef: React.RefObject<Animation | null>,
  pendingRef: React.RefObject<PendingCollapse | null>,
) {
  if (pendingRef.current) {
    const { animation, finishShrink } = pendingRef.current
    pendingRef.current = null
    animation.cancel()
    finishShrink?.()
  }
  activeRef.current?.cancel()
  activeRef.current = null
}

function shouldSkipAnimation(clip: HTMLElement, from: number, to: number) {
  const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
  return reduced || typeof clip.animate !== 'function' || Math.abs(to - from) < 1
}

function animateHeight(clip: HTMLElement, from: number, to: number) {
  return clip.animate([{ height: `${from}px` }, { height: `${to}px` }], {
    duration: 200,
    easing: 'ease-in-out',
    fill: 'forwards',
  })
}

function singleLineHeight(el: HTMLElement) {
  const parsed = Number.parseFloat(getComputedStyle(el).lineHeight)
  return Number.isFinite(parsed) ? parsed : 20
}
