import { type TextTerminal, createTextTerminal } from '@/lib/terminal-text'
import { cn } from '@/lib/utils'
import { useEffect, useImperativeHandle, useRef } from 'react'

import { TerminalOutputLoading } from './terminal'
import type { TerminalProps } from './terminal-view'

type TerminalTextProps = TerminalProps & {
  trackPendingLayout?: () => () => void
}

/** Renders read-only terminal output as styled text. */
export function TerminalText({
  ref,
  onReady,
  className,
  trackPendingLayout,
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
      data-slot="terminal-text"
      className={cn(
        'group/terminal-text overflow-auto overscroll-contain',
        className,
      )}
    >
      <TerminalOutputLoading className="hidden group-aria-busy/terminal-text:block" />
      <pre
        ref={preRef}
        className="text-m3-on-surface overflow-x-hidden font-mono text-xs leading-[1.35] wrap-anywhere whitespace-pre-wrap"
      />
    </div>
  )
}
