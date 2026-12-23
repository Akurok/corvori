import { clamp } from '@/lib/math'
import { cn } from '@/lib/utils'
import { easeOut, motion, type TargetAndTransition, useReducedMotion } from 'motion/react'
import { useEffectEvent, useLayoutEffect, useRef } from 'react'
import { indeterminateArc, waveEnvelope, wavePath } from './wavy-progress-circle-motion'

const TAU = Math.PI * 2
const FILL_MS = 180
// The determinate wave travels counterclockwise by one crest every 756 ms.
const WAVE_PERIOD_MS = 756

const unwind: TargetAndTransition = {
  strokeDashoffset: -1,
  strokeWidth: 0,
  transition: {
    strokeDashoffset: { duration: 0.75, ease: [0.4, 0, 0.9, 0.36] },
    strokeWidth: { delay: 0.5, duration: 0.25, ease: 'easeIn' },
  },
}

type WavyProgressCircleProps = {
  /** Progress from 0 to 1. Omit for an indeterminate indicator. */
  value?: number
  /** Show the indeterminate animation even when a value is supplied. */
  indeterminate?: boolean
  size?: number
  strokeWidth?: number
  /** Peak wave amplitude in px. */
  amplitude?: number
  /** Number of wave crests around the full circle. */
  waves?: number
  /** Wave phase drift in radians per second. Defaults to 0 for indeterminate. */
  speed?: number
  /** Animate the stroke into view on mount. */
  animateEntrance?: boolean
  className?: string
  trackClassName?: string
  fillClassName?: string
}

function WavyProgressCircle(props: WavyProgressCircleProps) {
  const { animateEntrance = true, className, trackClassName, fillClassName } = props
  const { size, strokeWidth, progress, radius, reducedMotion, fill, track } = useWave(
    props,
  )

  return (
    <svg
      data-slot='wavy-progress-circle'
      width={size}
      height={size}
      viewBox={`${-size / 2} ${-size / 2} ${size} ${size}`}
      role='progressbar'
      aria-label='Loading'
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={progress === undefined ? undefined : Math.round(progress * 100)}
      className={className}
    >
      <motion.g
        fill='none'
        strokeLinecap='round'
        strokeLinejoin='round'
        initial={animateEntrance && !reducedMotion ? { strokeWidth: 0 } : false}
        animate={{ strokeWidth, strokeDashoffset: 0 }}
        exit={progress === 1 && !reducedMotion ? unwind : undefined}
        transition={{ duration: 0.3, ease: [0.2, 0, 0, 1] }}
      >
        <circle
          ref={track}
          r={radius}
          pathLength={1}
          className={cn('stroke-m3-secondary-container', trackClassName)}
        />
        <path
          ref={fill}
          pathLength={1}
          className={cn('stroke-primary', fillClassName)}
        />
      </motion.g>
    </svg>
  )
}

function waveOptions(props: WavyProgressCircleProps) {
  const { value, indeterminate, size = 40, waves = 9, speed } = props
  const progress = indeterminate || value === undefined || !Number.isFinite(value)
    ? undefined
    : clamp(value, 0, 1)
  const scale = Math.min(1, size / 32)
  const strokeWidth = props.strokeWidth ?? 4 * scale
  const inset = props.amplitude ?? 2 * scale
  const radius = (size - strokeWidth) / 2 - inset
  const amplitude = props.amplitude ?? Math.min(2 * scale, radius * 0.06)
  const count = Math.max(1, Math.round(waves))
  const rate = speed === undefined
    ? (progress === undefined ? 0 : -1 / WAVE_PERIOD_MS)
    : speed / TAU / 1000
  // Allow for two round caps plus the visible space between them.
  const gap = strokeWidth * 1.375 / (TAU * radius)
  return { size, strokeWidth, progress, radius, amplitude, count, rate, gap }
}

function useWave(props: WavyProgressCircleProps) {
  const options = waveOptions(props)
  const { progress, radius, amplitude, count, rate, gap } = options
  const reducedMotion = useReducedMotion()
  const fill = useRef<SVGPathElement>(null)
  const track = useRef<SVGCircleElement>(null)
  const previous = useRef<Wave | undefined>(undefined)

  const draw = useEffectEvent((position: number | undefined, elapsed: number) => {
    const { rotation, sweep } = position === undefined
      ? indeterminateArc(elapsed)
      : { rotation: 0, sweep: position }
    const height = amplitude * (position === undefined ? 1 : waveEnvelope(position))
    const wave = { radius, height, count }
    if (!sameWave(previous.current, wave)) {
      fill.current!.setAttribute('d', wavePath(radius, height, count))
      previous.current = wave
    }
    const drift = height ? (elapsed * rate % 1) / count : 0
    drawArc(fill.current!, rotation, sweep, drift)
    drawTrack(track.current!, rotation, sweep, gap)
    return position === undefined || (height > 0 && rate !== 0)
  })

  const epoch = useRef<number | null>(null)
  const positionAt = useRef<(time: number) => number | undefined>(() => progress)

  useLayoutEffect(() => {
    const started = performance.now()
    epoch.current ??= started
    const origin = epoch.current
    // Sample the previous tween even if updates arrive faster than paint.
    const from = positionAt.current(started) ?? 0
    positionAt.current = (now) => {
      const t = clamp((now - started) / FILL_MS, 0, 1)
      if (reducedMotion || progress === undefined || t === 1) return progress
      return from + (progress - from) * easeOut(t)
    }

    let frame: number | undefined
    function tick(now: number) {
      const position = positionAt.current(now)
      const elapsed = reducedMotion ? 0 : Math.max(0, now - origin)
      const moving = draw(position, elapsed)
      if (!reducedMotion && (moving || position !== progress)) {
        frame = requestAnimationFrame(tick)
      }
    }

    tick(started)
    return () => {
      if (frame !== undefined) cancelAnimationFrame(frame)
    }
  }, [progress, reducedMotion, radius, amplitude, gap, count, rate])

  return { ...options, reducedMotion, fill, track }
}

type Wave = { radius: number; height: number; count: number }

function sameWave(previous: Wave | undefined, wave: Wave) {
  return previous?.radius === wave.radius && previous.height === wave.height
    && previous.count === wave.count
}

/** Counteract the wave's rotation along the path so progress stays anchored. */
function drawArc(path: SVGPathElement, rotation: number, sweep: number, drift: number) {
  path.setAttribute('transform', `rotate(${(rotation + drift) * 360 - 90})`)
  if (sweep === 1) {
    // Let the parent unwind the completed stroke on exit.
    path.setAttribute('stroke-dasharray', '1 1')
    path.removeAttribute('stroke-dashoffset')
    return
  }
  path.setAttribute('stroke-dasharray', `${sweep} ${1 - sweep}`)
  path.setAttribute('stroke-dashoffset', String(drift))
}

function drawTrack(
  track: SVGCircleElement,
  rotation: number,
  sweep: number,
  gap: number,
) {
  const length = 1 - sweep - gap * 2
  track.setAttribute('visibility', length > 0 ? 'visible' : 'hidden')
  track.setAttribute('transform', `rotate(${(rotation + sweep + gap) * 360 - 90})`)
  track.setAttribute('stroke-dasharray', `${Math.max(0, length)} 1`)
}

export { WavyProgressCircle }
export type { WavyProgressCircleProps }
