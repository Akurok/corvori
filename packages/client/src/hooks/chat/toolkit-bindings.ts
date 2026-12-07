import { extractErrorMessage } from '@/lib/errors'
import { api } from '@cv/convex/_generated/api'
import type { Id } from '@cv/convex/_generated/dataModel'
import { useQuery } from 'convex-helpers/react/cache/hooks'
import { useMutation } from 'convex/react'
import type { FunctionArgs } from 'convex/server'
import { useState } from 'react'

type Feedback = {
  serverId: string
  message: string
  error?: boolean
}

export function useToolkitBindings(toolkitId: Id<'toolkits'>) {
  const servers = useQuery(api.toolkits.bindings, { toolkitId })
  const configure = useMutation(api.toolkits.component)
  const testConnection = useMutation(api.mcpCatalogs.testToolkitConnection)
  const [busy, setBusy] = useState(false)
  const [feedback, setFeedback] = useState<Feedback>()

  async function run(
    serverId: Id<'mcpServers'>,
    operation: () => Promise<unknown>,
    message?: string,
  ) {
    setBusy(true)
    setFeedback(undefined)
    try {
      await operation()
      if (message) setFeedback({ serverId, message })
      return true
    } catch (cause) {
      setFeedback({
        serverId,
        message: extractErrorMessage(cause),
        error: true,
      })
      return false
    } finally {
      setBusy(false)
    }
  }

  function save(args: FunctionArgs<typeof api.toolkits.component>) {
    return run(
      args.serverId,
      () => configure(args),
      'Server settings saved.',
    )
  }

  function test(serverId: Id<'mcpServers'>) {
    return run(serverId, () => testConnection({ serverId }))
  }

  return { servers, busy, feedback, save, test }
}
