import { cn } from '@/lib/utils'
import { memo, useContext, useLayoutEffect, useRef, useState } from 'react'

import { RowRevealContext } from '../message-list/message-list-context'
import { observeCommandHighlight } from './command-highlight-queue'

type HighlightedLabel = { command: string; html: string }

/** Paints the command text before adding token colors in the viewport. */
export const HighlightedCommand = memo(function HighlightedCommand({
  command,
  wrap = false,
  className,
}: {
  command: string
  wrap?: boolean
  className?: string
}) {
  const revealing = useContext(RowRevealContext)
  const label = useRef<HTMLSpanElement>(null)
  const [result, setResult] = useState<HighlightedLabel>()
  const html = result?.command === command ? result.html : undefined

  useLayoutEffect(() => {
    if (revealing || html !== undefined) return
    return observeCommandHighlight(label.current!, command, (html) => {
      // Remove the focusable pre element used by standalone code blocks.
      setResult({ command, html: html.replace(/^<pre\b[^>]*>|<\/pre>$/g, '') })
    })
  }, [command, html, revealing])

  return (
    <span
      ref={label}
      data-slot='shell-command'
      className={cn(
        'shiki [&_code]:[font:inherit]',
        wrap ? 'break-all whitespace-pre-wrap' : 'whitespace-nowrap',
        '[&_.line_span]:[font-weight:inherit]! [&_.line_span]:not-italic!',
        html === undefined ? 'text-muted-foreground' : 'text-foreground',
        className,
      )}
      dangerouslySetInnerHTML={html === undefined
        ? undefined
        : { __html: html }}
    >
      {html === undefined ? <code>{command}</code> : undefined}
    </span>
  )
})
