import { advanceWorkDescriptions, startWorkDescriptions, workDescriptionDelay } from '@/lib/chat/work-description'
import type { summarizeWork } from '@/lib/chat/work-summary'
import { useReducedMotion } from 'motion/react'
import { useLayoutEffect, useRef, useState } from 'react'

type Summary = ReturnType<typeof summarizeWork>
type ActiveSource = {
  messageId: string
  firstSegment: number
  lastSegment: number
}
type Label = { text: string; description: boolean }
type Target = Label & { workId: string; transition: 'none' | 'fade' | 'reveal' }

type WorkRun = {
  workId: string
  playback: ReturnType<typeof startWorkDescriptions>
  source: { messageId: string; firstSegment: number }
}

/** Plays descriptions while the work is active and settles on its final summary. */
export function useWorkDescription(
  workId: string,
  summary: Summary,
  active: ActiveSource | undefined,
) {
  const [target, setTarget] = useState(() => initialTarget(workId, summary, active))
  const run = useRef<WorkRun | null>(null)
  const messageId = active?.messageId
  const firstSegment = active?.firstSegment ?? 0
  const lastSegment = active?.lastSegment ?? 0

  useLayoutEffect(() => {
    if (!messageId) {
      const transition = run.current?.workId === workId ? 'fade' : 'none'
      run.current = null
      setTarget({ ...initialTarget(workId, summary), transition })
      return
    }

    const current = run.current?.workId === workId ? run.current : {
      workId,
      playback: startWorkDescriptions(summary.descriptions, performance.now()),
      source: { messageId, firstSegment: lastSegment },
    }
    if (current.source.messageId !== messageId) {
      current.source = { messageId, firstSegment }
    }
    run.current = current

    let timer: ReturnType<typeof setTimeout> | undefined
    function advance() {
      const now = performance.now()
      current.playback = advanceWorkDescriptions(
        current.playback,
        summary.descriptions,
        current.source,
        now,
      )
      const selected = current.playback.selected
      setTarget({
        workId,
        text: selected?.text ?? summary.activity,
        description: Boolean(selected),
        transition: 'reveal',
      })
      const delay = workDescriptionDelay(current.playback, now)
      if (delay !== undefined) timer = setTimeout(advance, delay)
    }
    advance()
    return () => clearTimeout(timer)
  }, [workId, summary, messageId, firstSegment, lastSegment])

  return useWorkLabelFade(target)
}

function initialTarget(
  workId: string,
  summary: Summary,
  active?: ActiveSource,
): Target {
  const latest = active ? summary.descriptions.at(-1) : undefined
  return {
    workId,
    text: latest?.text ?? summary.label,
    description: summary.descriptions.length > 0,
    transition: active ? 'reveal' : 'none',
  }
}

/** Swaps labels after the fade-out and reveals newly selected live descriptions. */
function useWorkLabelFade(target: Target) {
  const labelRef = useRef<HTMLSpanElement>(null)
  const reducedMotion = useReducedMotion()
  const [state, setState] = useState({ target, visible: target, fading: false })
  const { visible, fading } = state
  const revealing = visible.transition === 'reveal'
  const stopMotion = reducedMotion && (fading || revealing)
  if (state.target !== target || stopMotion) {
    const sameWork = visible.workId === target.workId
    const changedText = visible.text !== target.text
    const hasDescription = visible.description || target.description
    const animate = target.transition !== 'none' && hasDescription
    const fade = sameWork && changedText && !reducedMotion && (animate || fading)
    const keepReveal = !stopMotion && sameWork && !changedText
      && revealing && target.transition === 'reveal'
    const next = { ...target, transition: keepReveal ? 'reveal' : 'none' } as const
    setState({ target, visible: fade ? visible : next, fading: fade })
  }

  useLayoutEffect(() => {
    if (!fading) return
    const transition = labelRef.current?.getAnimations().find(isOpacityTransition)
    let superseded = false
    const swap = () => {
      if (superseded) return
      setState(({ target }) => ({ target, visible: target, fading: false }))
    }
    // Let the browser reach zero opacity before swapping the text.
    void Promise.resolve(transition?.finished).then(swap, swap)
    return () => {
      superseded = true
    }
  }, [fading, target.workId])

  return {
    label: visible.text,
    labelRef,
    fading: fading && !reducedMotion,
    revealing: revealing && !reducedMotion,
  }
}

function isOpacityTransition(animation: Animation) {
  return animation instanceof CSSTransition
    && animation.transitionProperty === 'opacity'
}
