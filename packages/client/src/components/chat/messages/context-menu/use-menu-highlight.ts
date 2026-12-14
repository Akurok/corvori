import { useCallback, useEffect, useRef } from 'react'

import { type HighlightSelection, useMessageHighlight } from '../message-highlight-context'

/** Owns the active context-menu highlight and temporary item hover previews. */
export function useMenuHighlight(base: HighlightSelection | null) {
  const setTarget = useMessageHighlight()?.setTarget
  const activeRef = useRef<HighlightSelection | null>(null)
  const ownerRef = useRef<unknown>(null)

  const clear = useCallback(() => {
    const previous = activeRef.current
    if (!previous) return
    activeRef.current = null
    ownerRef.current = null
    setTarget?.((current) => (current === previous ? null : current))
  }, [setTarget])
  useEffect(() => clear, [clear])

  const sync = useCallback(
    (next: HighlightSelection) => {
      if (!activeRef.current) return
      activeRef.current = next
      ownerRef.current = null
      setTarget?.(next)
    },
    [setTarget],
  )

  const onOpenChange = useCallback(
    (open: boolean) => {
      if (!open) return clear()
      activeRef.current = base
      ownerRef.current = null
      setTarget?.(base)
    },
    [base, clear, setTarget],
  )

  const preview = useCallback(
    (
      next: HighlightSelection | null | undefined,
      active: boolean,
      source?: unknown,
    ) => {
      if (!activeRef.current || !base || !next) return
      const owner = source ?? next
      if (active) {
        activeRef.current = next
        ownerRef.current = owner
        setTarget?.(next)
      } else if (activeRef.current === next && ownerRef.current === owner) {
        activeRef.current = base
        ownerRef.current = null
        setTarget?.((current) => (current === next ? base : current))
      }
    },
    [base, setTarget],
  )

  return { onOpenChange, preview, sync }
}
