import { installCloseGuard } from '@/lib/close-guard'
import { useEffect } from 'react'

/** Registers the unload warning only while the composer has a draft. */
export function useComposerCloseGuard(hasContent: boolean) {
  useEffect(() => {
    if (hasContent) return installCloseGuard()
  }, [hasContent])
}
