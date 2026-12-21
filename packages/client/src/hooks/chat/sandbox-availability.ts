import { api } from '@cv/convex/_generated/api'
import type { SandboxAvailability } from '@cv/core/shell/job-protocol'
import { useAction } from 'convex/react'
import { useEffect, useState } from 'react'

export function useSandboxAvailability(enabled: boolean) {
  const check = useAction(api.actions.workspaces.sandboxStatus)
  const [availability, setAvailability] = useState<SandboxAvailability>()

  useEffect(() => {
    if (!enabled) return
    let cancelled = false
    let pending = false

    async function refresh() {
      if (pending) return
      pending = true
      try {
        const status = await check({})
        if (!cancelled) setAvailability(status)
      } catch {
        if (!cancelled) setAvailability(undefined)
      } finally {
        pending = false
      }
    }

    void refresh()
    const timer = setInterval(refresh, 15_000)
    window.addEventListener('focus', refresh)
    return () => {
      cancelled = true
      clearInterval(timer)
      window.removeEventListener('focus', refresh)
    }
  }, [enabled, check])

  return enabled ? availability : undefined
}
