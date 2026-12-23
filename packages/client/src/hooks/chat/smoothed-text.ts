import { STREAM_PATCH_INTERVAL_MS } from '@cv/core/const'
import { useEffect, useRef, useState } from 'react'

const MS_PER_CHARACTER = 25
const REVEAL_WINDOW_MS = STREAM_PATCH_INTERVAL_MS - 16
export const TEXT_FADE_MS = 160

type Reveal = { from: number; to: number; time: number }
export type TextDisplay = { text: string; reveals: Reveal[] }

const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' })

type SmoothTextOptions = {
  fade?: boolean
  initialText?: string
  maxDurationMs?: number
  msPerCharacter?: number
}

function revealBoundary(
  text: string,
  segments: Intl.Segments,
  index: number,
  previous: number,
) {
  if (index === text.length) return index
  // Avoid revealing a partial Markdown opener or grapheme.
  while (index > previous && /[*`]/.test(text[index - 1])) {
    index--
  }
  return Math.max(previous, segments.containing(index)?.index ?? index)
}

type RevealFrame = (text: string, range?: Reveal) => void

function animateText(
  text: string,
  from: number,
  duration: number,
  reveal: RevealFrame,
) {
  const count = text.length - from
  const segments = graphemes.segment(text)
  const started = performance.now()
  let index = from
  let frame: number

  const tick = (now: number) => {
    const progress = duration ? Math.min(1, (now - started) / duration) : 1
    const target = from + Math.min(count, Math.max(1, Math.floor(count * progress)))
    const end = revealBoundary(text, segments, target, index)
    if (end > index || !count) {
      reveal(text.slice(0, end), count ? { from: index, to: end, time: now } : undefined)
      index = end
    }
    if (index < text.length) frame = requestAnimationFrame(tick)
  }
  frame = requestAnimationFrame(tick)
  return () => cancelAnimationFrame(frame)
}

/** Paces incoming text and exposes the ranges that are still fading in. */
export function useSmoothedText(
  text: string,
  streaming: boolean,
  options?: SmoothTextOptions,
) {
  const {
    fade = true,
    initialText = text,
    maxDurationMs = REVEAL_WINDOW_MS,
    msPerCharacter = MS_PER_CHARACTER,
  } = options ?? {}
  const [display, setDisplay] = useState<TextDisplay>({ text: initialText, reveals: [] })
  const revealed = useRef(initialText)

  useEffect(() => {
    const previous = revealed.current
    if (previous === text) return

    const from = streaming && text.startsWith(previous) ? previous.length : text.length
    const count = text.length - from
    const duration = Math.min(maxDurationMs, count * msPerCharacter)
    return animateText(text, from, duration, (next, range) => {
      revealed.current = next
      setDisplay(({ reveals }) => ({
        text: next,
        reveals: fade && range
          ? [...reveals.filter(({ time }) => range.time - time < TEXT_FADE_MS), range]
          : [],
      }))
    })
  }, [fade, maxDurationMs, msPerCharacter, streaming, text])

  useEffect(() => {
    if (!display.reveals.length || display.text !== text) return
    const timeout = setTimeout(() => {
      setDisplay(current => current === display ? { text, reveals: [] } : current)
    }, TEXT_FADE_MS)
    return () => clearTimeout(timeout)
  }, [display, text])

  return streaming && text.startsWith(display.text) ? display : { text, reveals: [] }
}
