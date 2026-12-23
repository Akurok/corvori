import { clamp } from '@/lib/math'
import { cubicBezier } from 'motion/react'

const TAU = 2 * Math.PI
const SWEEP_MS = 3000
const TURN_MS = 500
const TURN_INTERVAL = 1500
// The reference completes three steady revolutions over 370 frames at 60 fps.
const LOOP_MS = 370 * 1000 / 60
const ease = cubicBezier(0.2, 0, 0, 1)

/** Return rotation and arc length in turns, starting at twelve o'clock. */
export function indeterminateArc(elapsed: number) {
  const time = elapsed % LOOP_MS
  const turn = Math.min(3, Math.floor(time / TURN_INTERVAL))
  const fraction = clamp((time - turn * TURN_INTERVAL) / TURN_MS, 0, 1)
  const rotation = 3 * time / LOOP_MS + (turn + ease(fraction)) / 4
  const grow = ease(Math.min(time / SWEEP_MS, 1))
  const shrink = ease(clamp(time / SWEEP_MS - 1, 0, 1))
  return { rotation, sweep: 0.12 + 0.68 * (grow - shrink) }
}

/** Start with a round dot and settle back into a smooth ring at completion. */
export function waveEnvelope(progress: number) {
  const t = clamp(Math.min((progress - 0.08) / 0.16, (1 - progress) / 0.14), 0, 1)
  return t * t * (3 - 2 * t)
}

/** Keep the centerline radius independent of wave height. */
export function wavePath(radius: number, amplitude: number, waves: number) {
  const points: string[] = []
  const samples = 24 * waves
  for (let i = 0; i < samples; i++) {
    const angle = TAU * i / samples
    const r = radius + amplitude * Math.cos(waves * angle)
    const x = (r * Math.cos(angle)).toFixed(3)
    const y = (r * Math.sin(angle)).toFixed(3)
    points.push(`${x} ${y}`)
  }
  return `M ${points.join(' L ')} Z`
}
