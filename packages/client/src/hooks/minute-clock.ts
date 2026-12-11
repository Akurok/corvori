import { useSyncExternalStore } from 'react'

const TICK_MS = 60_000

const listeners = new Set<() => void>()
let currentNow = Date.now()
let timer: ReturnType<typeof setInterval> | null = null

function subscribe(listener: () => void) {
  if (listeners.size === 0) {
    currentNow = Date.now()
    timer = setInterval(() => {
      currentNow = Date.now()
      for (const notify of listeners) notify()
    }, TICK_MS)
  }
  listeners.add(listener)

  return () => {
    listeners.delete(listener)
    if (listeners.size === 0 && timer !== null) {
      clearInterval(timer)
      timer = null
    }
  }
}

function getSnapshot() {
  return currentNow
}

/** Shares a single minute-granularity clock across visible relative timestamps. */
export function useMinuteClock(): number {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
}
