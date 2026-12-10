import { createTextTerminal, type TextTerminal } from '@/lib/terminal-text'
import { cn } from '@/lib/utils'
import { type ReactNode, useEffect, useImperativeHandle, useRef } from 'react'

import { TerminalOutputLoading } from './terminal'
import type { TerminalProps } from './terminal-view'

type TerminalTextProps = TerminalProps & {
  trackPendingLayout?: () => () => void
  /** Rendered inside the scroll container ahead of the output lines. */
  header?: ReactNode
  /** Shown inside the terminal box when there is no visible output yet. */
  emptyLabel?: string
}

/** Renders read-only terminal output as styled text. */
export function TerminalText({
  ref,
  onReady,
  className,
  trackPendingLayout,
  header,
  emptyLabel,
}: TerminalTextProps) {
  const scrollRef = useRef<HTMLDivElement>(null)
  const preRef = useRef<HTMLPreElement>(null)
  const handleRef = useRef<TextTerminal | null>(null)
  handleRef.current ??= createTextTerminal({
    scroll: () => scrollRef.current,
    lines: () => preRef.current,
    trackPendingLayout,
  })

  useImperativeHandle(ref, () => handleRef.current as TextTerminal, [])

  const onReadyRef = useRef(onReady)
  useEffect(() => {
    onReadyRef.current = onReady
  })

  useEffect(() => {
    const terminal = handleRef.current
    terminal?.flush()
    onReadyRef.current?.()
    return () => terminal?.clear()
  }, [])

  return (
    <div
      ref={scrollRef}
      data-slot='terminal-text'
      className={cn(
        'group/terminal-text overflow-auto overscroll-contain',
        className,
      )}
    >
      {header}
      <TerminalOutputLoading className='hidden group-aria-busy/terminal-text:block' />
      {emptyLabel && (
        <div
          data-slot='terminal-empty'
          className='text-muted-foreground font-mono text-xs leading-[1.35] select-none group-aria-busy/terminal-text:hidden'
        >
          {emptyLabel}
        </div>
      )}
      <pre
        ref={preRef}
        className={cn(
          'text-m3-on-surface overflow-x-hidden font-mono text-xs leading-[1.35] wrap-anywhere whitespace-pre-wrap',
          emptyLabel && 'hidden',
        )}
      />
    </div>
  )
}
