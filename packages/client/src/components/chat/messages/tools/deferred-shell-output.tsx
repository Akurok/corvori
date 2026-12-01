import { useCollapsible } from '@/components/ui/collapsible'
import { TerminalOutputLoading } from '@/components/ui/terminal'
import { type ReactNode, useEffect, useRef, useState } from 'react'

import { useMessageList } from '../message-list/message-list-context'

type DeferredShellOutputProps = {
  children: ReactNode
  priority?: boolean
  fixedHeight?: boolean
}

/** Lets the command paint before mounting output close to the viewport. */
export function DeferredShellOutput(props: DeferredShellOutputProps) {
  const { isOpen } = useCollapsible()
  return isOpen ? <VisibleShellOutput {...props} /> : null
}

function VisibleShellOutput({
  children,
  priority,
  fixedHeight,
}: DeferredShellOutputProps) {
  const placeholder = useRef<HTMLDivElement>(null)
  const [ready, setReady] = useState(false)
  const trackPendingLayout = useMessageList()?.trackPendingLayout
  if (priority && !ready) setReady(true)

  useEffect(() => {
    const element = placeholder.current
    if (!element || ready) return
    // Measure the shell itself so a reversing body animation can't clip the target.
    const shell = element.closest('[data-open]') ?? element
    let active = true
    let frame = 0
    let release: (() => void) | undefined
    const schedule = () => {
      if (!active || frame) return
      release = trackPendingLayout?.()
      frame = requestAnimationFrame(() => setReady(true))
    }
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (!entry?.isIntersecting) return
        observer.disconnect()
        schedule()
      },
      { rootMargin: '200px 0px' },
    )
    const { top, bottom } = shell.getBoundingClientRect()
    // Let an on-screen shell mount output on the same frame the panel opens.
    if (bottom > 0 && top < window.innerHeight) schedule()
    else observer.observe(shell)
    return () => {
      active = false
      observer.disconnect()
      cancelAnimationFrame(frame)
      release?.()
    }
  }, [ready, trackPendingLayout])

  if (ready) return children
  return (
    <div
      ref={placeholder}
      aria-busy="true"
      className={fixedHeight ? 'relative h-72' : 'relative min-h-4'}
    >
      <TerminalOutputLoading className="absolute" />
    </div>
  )
}
