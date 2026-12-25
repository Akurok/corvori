import { useReducedMotion } from 'motion/react'
import { useEffect, useState } from 'react'

export const TEXT_FADE_MS = 160
export type Reveal = { from: number; to: number; time: number }

export type TextDisplay = { text: string; reveals: Reveal[] }
type Stream = { live: boolean; target: string; from: number; display: TextDisplay }

const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' })

/** Pace only live appends and their final batch. History and edits appear immediately. */
function begin(target: string, live: boolean, previous?: Stream): Stream {
  const prior = previous?.display ?? { text: '', reveals: [] }
  const append = (live || previous?.live) && target.startsWith(prior.text)
  const display = append && target !== prior.text ? prior : { text: target, reveals: [] }
  return { live, target, from: display.text.length, display }
}

function advance(stream: Stream, end: number, now: number): Stream {
  const { display, target } = stream
  const reveals = display.reveals.filter(({ time }) => now - time < TEXT_FADE_MS)
  reveals.push({ from: display.text.length, to: end, time: now })
  return { ...stream, display: { text: target.slice(0, end), reveals } }
}

type Timing = { msPerCharacter: number; maxDurationMs: number }

/** Accelerate long streaming bursts unless the caller supplies its own timing. */
function revealDuration(count: number, timing?: Timing) {
  if (timing) return Math.min(timing.maxDurationMs, count * timing.msPerCharacter)
  return Math.min(count * 18, 160 + count * 5, 1600)
}

function animateText(
  text: string,
  from: number,
  duration: number,
  reveal: (end: number, now: number) => void,
) {
  const count = text.length - from
  const segments = graphemes.segment(text)
  const started = performance.now()
  let previous = from
  let frame: number

  const tick = (now: number) => {
    const progress = Math.min(1, (now - started) / duration)
    let end = from + Math.max(1, Math.floor(count * progress))
    // Avoid revealing a partial Markdown opener or grapheme.
    if (end < text.length) {
      while (end > previous && /[*`]/.test(text[end - 1])) end--
      end = segments.containing(end)?.index ?? end
    }
    if (end > previous) {
      reveal(end, now)
      previous = end
    }
    if (end < text.length) frame = requestAnimationFrame(tick)
  }
  frame = requestAnimationFrame(tick)
  return () => cancelAnimationFrame(frame)
}

export function useSmoothedText(
  text: string,
  streaming: boolean,
  timing?: Timing,
): TextDisplay {
  const reduced = useReducedMotion()
  const live = streaming && !reduced
  const [stream, setStream] = useState(() => begin(text, live))
  if (stream.target !== text || stream.live !== live) {
    setStream(begin(text, live, reduced ? undefined : stream))
  }

  const { display, from } = stream
  const duration = revealDuration(text.length - from, timing)
  useEffect(() => {
    if (from >= text.length) return
    let cleanup: ReturnType<typeof setTimeout> | undefined
    const cancel = animateText(text, from, duration, (end, now) => {
      setStream(current => current.target === text ? advance(current, end, now) : current)
      if (end !== text.length) return
      // Retire the last spans even when no further stream updates arrive.
      cleanup = setTimeout(() => {
        setStream(current =>
          current.target === text
            ? { ...current, display: { text, reveals: [] } }
            : current
        )
      }, TEXT_FADE_MS)
    })
    return () => {
      cancel()
      clearTimeout(cleanup)
    }
  }, [text, from, duration])

  return display
}
