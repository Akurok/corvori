import { type ComponentType, lazy, type LazyExoticComponent } from 'react'

// Matches React's own `lazy<T extends ComponentType<any>>` constraint.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyComponent = ComponentType<any>

export type PrefetchableLazyComponent<T extends AnyComponent> =
  & LazyExoticComponent<T>
  & {
    /** Starts loading the component's module chunk ahead of rendering it. */
    prefetch: () => void
  }

/** Creates a lazy component with a deduplicated `prefetch()` helper. */
export function lazyWithPrefetch<T extends AnyComponent>(
  loader: () => Promise<{ default: T }>,
): PrefetchableLazyComponent<T> {
  let pending: Promise<{ default: T }> | null = null

  const load = () => {
    if (!pending) {
      pending = loader().catch((error) => {
        pending = null
        throw error
      })
    }
    return pending
  }

  return Object.assign(lazy(load), {
    prefetch() {
      void load().catch(() => {})
    },
  })
}

/** Runs a low-priority callback once the browser is idle, returning a cancel function. */
export function scheduleIdle(callback: () => void, timeout = 2000): () => void {
  if (typeof window === 'undefined') return () => {}

  if (typeof window.requestIdleCallback === 'function') {
    const id = window.requestIdleCallback(() => callback(), { timeout })
    return () => window.cancelIdleCallback(id)
  }

  const id = window.setTimeout(callback, Math.min(timeout, 1000))
  return () => window.clearTimeout(id)
}
