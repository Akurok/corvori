import { toolExpansion } from '@/lib/chat/tool-expansion'
import { useCallback, useSyncExternalStore } from 'react'

export function useToolExpansion(key: string) {
  const open = useSyncExternalStore(
    toolExpansion.subscribe,
    () => toolExpansion.get(key),
    () => undefined,
  )
  const setOpen = useCallback(
    (next: boolean) => toolExpansion.set([key], next),
    [key],
  )
  return [open, setOpen] as const
}
