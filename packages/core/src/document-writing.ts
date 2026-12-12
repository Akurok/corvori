import type { CacheUsage } from './cache-usage'

export type WritingPoint = { uid: string; offset: number }
export type WritingAnchor = WritingPoint & { fingerprint: string }
export type WritingOperation = 'continue' | 'insert' | 'reword'

export type WritingReport = {
  window: number
  output: number
  estimatedOutput: boolean
  instructions: number
  references: number
  chapters: number
  manuscript: number
  operation: number
  prefix: number
  headroom?: number
  truncated: boolean
  unavailable: boolean
  sources: string[]
  inputTokens?: number
  outputTokens?: number
  cache?: CacheUsage
  attempts: number
}

export type WritingResult = {
  text: string
  correction: boolean
  truncated: boolean
  anchor?: WritingAnchor
  report: WritingReport
}

/** Consume cumulative stream snapshots. Never publish a partial echo. */
export function reconcileOverlap(text: string, overlap: string, final = false) {
  if (text.startsWith(overlap)) {
    const rest = text.slice(overlap.length)
    if (!final || rest.trim()) return { text: rest, mismatch: false }
  }
  const pending = !final && overlap.startsWith(text)
  return { text: '', mismatch: !pending }
}

/** Flag an echoed phrase for review without guessing where to cut it. */
export function needsCorrection(text: string, overlap: string) {
  const clean = (s: string) => s.trim().replace(/\s+/gu, ' ').toLowerCase()
  const start = clean(text)
  const phrase = clean(overlap)
  if (!phrase) return false
  if (start.startsWith(phrase)) return true
  const words = phrase.split(' ')
  return words.some((_, i) => {
    const tail = words.slice(i).join(' ')
    return tail.length >= 8 && start.startsWith(tail)
  })
}
