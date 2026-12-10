import {
  MAX_COLLAPSED_ROW_HEIGHT,
  type RowTransition,
  type createRowExpansionStore,
} from '@/lib/chat/row-expansion-state'
import type { MessageRow } from '@/lib/chat/rows'
import { cn } from '@/lib/utils'
import {
  type ReactNode,
  type RefObject,
  useLayoutEffect,
  useSyncExternalStore,
} from 'react'
import type { WindowVirtualizerHandle } from 'virtua'

import { RowRevealContext, usePendingMessageLayout } from './message-list/message-list-context'

/** Animates reserved height while the transcript positions the content layer. */
export function VirtualizedRowTransition({
  state,
  children,
}: {
  state?: RowTransition['phase']
  children: ReactNode
}) {
  usePendingMessageLayout(!!state)
  const collapsed = state === 'closing' || state === 'preparing'
  return (
    <div
      data-slot="virtualized-row-transition"
      data-state={state}
      inert={collapsed}
      className={cn(
        'grid',
        (state === 'opening' || state === 'closing') &&
          'transition-[grid-template-rows,opacity] duration-200 ease-in-out motion-reduce:transition-none',
        collapsed ? 'grid-rows-[0fr] opacity-0' : 'grid-rows-[1fr] opacity-100',
      )}
    >
      <div className="min-h-0 min-w-0">
        <div data-slot="virtualized-row-content" className="flow-root">
          <RowRevealContext.Provider value={!!state}>
            {children}
          </RowRevealContext.Provider>
        </div>
      </div>
    </div>
  )
}

type TransitionLayout = {
  rows: readonly MessageRow[]
  root: RefObject<HTMLDivElement | null>
  virtualizer: RefObject<WindowVirtualizerHandle | null>
}

/** Coordinates row animations with the virtualizer's measurements. */
export function useRowTransitions(
  store: ReturnType<typeof createRowExpansionStore>,
  layout: TransitionLayout,
) {
  const transitions = useSyncExternalStore(
    store.subscribe,
    store.getTransitions,
  )
  useLayoutEffect(() => {
    const preparing = [...transitions].filter(
      ([, transition]) => transition.phase === 'preparing',
    )
    if (!preparing.length) return
    const start = () => {
      for (const [id, transition] of preparing) {
        store.startOpening(id, transition)
      }
    }
    // Let the collapsed rows paint before changing their transition targets.
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(start)
    })
    return () => cancelAnimationFrame(frame)
  }, [store, transitions])

  useOpeningRows(store, transitions, layout.root)
  useClosingRows(store, transitions, layout)
  return transitions
}

function useOpeningRows(
  store: ReturnType<typeof createRowExpansionStore>,
  transitions: ReadonlyMap<string, RowTransition>,
  root: TransitionLayout['root'],
) {
  useLayoutEffect(() => {
    let opening = [...transitions].filter(
      ([, transition]) =>
        transition.phase === 'opening' && transition.detailWindow,
    )
    const container = root.current
    if (!opening.length || !container) return
    const settledFrames = new Map<string, number>()

    let frame = requestAnimationFrame(function check() {
      opening = opening.filter(([id, transition]) => {
        const panels = container.querySelectorAll(
          `[data-work-id="${CSS.escape(id)}"] > [data-state="opening"]`,
        )
        if (Array.from(panels).some(isAnimating)) {
          settledFrames.delete(id)
          return true
        }
        // Give the virtualizer time to commit the final row measurements.
        const frames = settledFrames.get(id) ?? 0
        if (frames < 2) {
          settledFrames.set(id, frames + 1)
          return true
        }
        store.finishOpening(id, transition)
        return false
      })
      if (opening.length) frame = requestAnimationFrame(check)
    })
    return () => cancelAnimationFrame(frame)
  }, [root, store, transitions])
}

function isAnimating(element: Element) {
  return element.getAnimations().some((animation) =>
    animation.playState !== 'finished'
  )
}

function useClosingRows(
  store: ReturnType<typeof createRowExpansionStore>,
  transitions: ReadonlyMap<string, RowTransition>,
  { rows, root, virtualizer }: TransitionLayout,
) {
  useLayoutEffect(() => {
    let closing = [...transitions].filter(
      ([, transition]) => transition.phase === 'closing',
    )
    const container = root.current
    const instance = virtualizer.current
    if (!closing.length || !container || !instance) return

    const indices = new Map(rows.map((row, index) => [row.key, index]))
    const isSettled = (key: string) =>
      closingRowSettled(container, instance, key, indices.get(key))

    let frame: number
    const check = () => {
      closing = closing.filter(([id, transition]) => {
        if (![...transition.mountedRows].every(isSettled)) return true
        store.finishClosing(id, transition)
        return false
      })
      if (closing.length) frame = requestAnimationFrame(check)
    }
    frame = requestAnimationFrame(check)

    return () => cancelAnimationFrame(frame)
  }, [rows, root, store, transitions, virtualizer])
}

/** An unmounted row has no animation left for the viewport to display. */
function closingRowSettled(
  root: HTMLElement,
  virtualizer: WindowVirtualizerHandle,
  key: string,
  index?: number,
) {
  if (index === undefined) return true

  const item = root.querySelector(`[data-row-key="${CSS.escape(key)}"]`)
  const row = item?.querySelector(
    ':scope > [data-slot="virtualized-row-transition"][data-state="closing"]',
  )
  if (!item || !row) return true

  const collapsedHeight = row.getBoundingClientRect().height
  if (collapsedHeight > MAX_COLLAPSED_ROW_HEIGHT) return false

  // The measured item can include fixed message padding below the transition.
  const itemHeight = item.getBoundingClientRect().height
  const measured = Math.abs(virtualizer.getItemSize(index) - itemHeight)
    <= MAX_COLLAPSED_ROW_HEIGHT
  if (!measured) return false

  return !isAnimating(row)
}

/** Limits closing animations to mounted rows and respects reduced motion. */
export function getMountedTransitionRows(
  attribute: 'data-work-id' | 'data-note-group-id',
  id: string,
) {
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return
  return new Set(
    Array.from(
      document.querySelectorAll<HTMLElement>(
        `[${attribute}="${CSS.escape(id)}"]`,
      ),
      (element) => element.dataset.rowKey!,
    ),
  )
}
