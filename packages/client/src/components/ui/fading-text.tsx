import { TEXT_FADE_MS, type TextDisplay } from '@/hooks/chat/smoothed-text'
import type { ReactNode } from 'react'

type FadingTextProps = TextDisplay & {
  /** Position of this text leaf in the source being revealed. */
  offset?: number
}

/** Keep settled text in one node and animate each newly painted batch once. */
export function FadingText({ text, reveals, offset = 0 }: FadingTextProps) {
  if (!reveals.length) return text
  const parts: ReactNode[] = []
  let position = 0
  for (const { from, to } of reveals) {
    const start = Math.max(0, from - offset)
    const end = Math.min(text.length, to - offset)
    if (start >= end) continue
    if (position < start) parts.push(text.slice(position, start))
    parts.push(
      <span
        key={from}
        className='stream-text-fade'
        style={{ animationDuration: TEXT_FADE_MS + 'ms' }}
      >
        {text.slice(start, end)}
      </span>,
    )
    position = end
  }
  if (position < text.length) parts.push(text.slice(position))
  return parts
}
