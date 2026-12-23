import { useCallback, useState, useSyncExternalStore } from 'react'

const openByKey = new Map<string, boolean>()
const listeners = new Set<() => void>()

const noopSubscribe = () => () => {}

const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

function setOpen(key: string, open: boolean) {
  if ((openByKey.get(key) ?? false) === open) return
  openByKey.set(key, open)
  listeners.forEach((listener) => listener())
}

/** Allows keeping collapsibles expanded when they remount. */
export function useCollapsible(key?: string, defaultOpen = false) {
  const [localOpen, setLocalOpen] = useState(defaultOpen)
  const storedOpen = useSyncExternalStore(
    key ? subscribe : noopSubscribe,
    () => (key ? (openByKey.get(key) ?? defaultOpen) : defaultOpen),
    () => defaultOpen,
  )
  const onOpenChange = useCallback(
    (next: boolean) => {
      if (key) setOpen(key, next)
      else setLocalOpen(next)
    },
    [key],
  )
  return [key ? storedOpen : localOpen, onOpenChange] as const
}
