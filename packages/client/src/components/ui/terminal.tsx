import { cn } from '@/lib/utils'
import { lazy, Suspense } from 'react'

import type { TerminalProps } from './terminal-view'

export type { TerminalHandle, TerminalProps } from './terminal-view'

const selectionReaders = new WeakMap<Element, () => string>()

export function registerTerminalSelection(element: Element, read: () => string) {
  selectionReaders.set(element, read)
  return () => selectionReaders.delete(element)
}

/** Reads the selection from the xterm instance under the menu target. */
export function readTerminalSelection(target: Element | null) {
  const terminal = target?.closest('[data-slot="terminal"]')
  return terminal ? selectionReaders.get(terminal)?.() : undefined
}

/** The terminal's box, shared with the Suspense fallback to keep the layout stable */
export const TERMINAL_BOX = 'h-72 overflow-hidden'

export function TerminalOutputLoading({ className }: { className?: string }) {
  return (
    <span
      className={cn(
        'text-muted-foreground font-mono text-xs leading-[1.35] select-none',
        className,
      )}
    >
      Loading shell output…
    </span>
  )
}

export function TerminalLoading({ className }: { className?: string }) {
  return (
    <div aria-busy='true' className={cn(TERMINAL_BOX, className)}>
      <TerminalOutputLoading />
    </div>
  )
}

const importTerminalView = () => import('./terminal-view')

const TerminalView = lazy(() =>
  importTerminalView().then((module) => ({
    default: module.TerminalView,
  }))
)

/**
 * Lazy boundary for the xterm.js terminal. Keeps xterm.js and its CSS in a
 * separate chunk that only loads when a terminal is actually rendered.
 */
export function Terminal(props: TerminalProps) {
  return (
    <Suspense fallback={<TerminalLoading className={props.className} />}>
      <TerminalView {...props} />
    </Suspense>
  )
}
