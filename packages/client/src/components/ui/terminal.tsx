import { cn } from '@/lib/utils'
import { Suspense, lazy } from 'react'

import type { TerminalProps } from './terminal-view'

export type { TerminalHandle, TerminalProps } from './terminal-view'

/** The terminal's box, shared with the Suspense fallback to keep the layout stable */
export const TERMINAL_BOX = 'h-72 overflow-hidden'

export function TerminalOutputLoading({ className }: { className?: string }) {
  return (
    <span className={cn('text-muted-foreground text-xs', className)}>
      Loading shell output…
    </span>
  )
}

const importTerminalView = () => import('./terminal-view')

const TerminalView = lazy(() =>
  importTerminalView().then((module) => ({
    default: module.TerminalView,
  })),
)

/**
 * Lazy boundary for the xterm.js terminal. Keeps xterm.js and its CSS in a
 * separate chunk that only loads when a terminal is actually rendered.
 */
export function Terminal(props: TerminalProps) {
  return (
    <Suspense
      fallback={
        <div aria-busy="true" className={cn(TERMINAL_BOX, props.className)}>
          <TerminalOutputLoading />
        </div>
      }
    >
      <TerminalView {...props} />
    </Suspense>
  )
}
