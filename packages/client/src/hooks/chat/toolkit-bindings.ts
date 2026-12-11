import { extractErrorMessage } from '@/lib/errors'
import type { Id } from '@cv/convex/_generated/dataModel'
import type * as mcpCatalogs from '@cv/convex/mcpCatalogs'
import type * as toolkits from '@cv/convex/toolkits'
import { useQuery } from 'convex-helpers/react/cache/hooks'
import { useMutation } from 'convex/react'
import { type ApiFromModules, type FilterApi, type FunctionArgs, type FunctionReference, makeFunctionReference } from 'convex/server'
import { useState } from 'react'

// Infer only the endpoints used by this hook from their server declarations.
type ToolkitBindingsApi = FilterApi<
  ApiFromModules<{
    toolkits: Pick<typeof toolkits, 'bindings' | 'component'>
    mcpCatalogs: Pick<typeof mcpCatalogs, 'testToolkitConnection'>
  }>,
  FunctionReference<'query' | 'mutation', 'public'>
>

const bindings: ToolkitBindingsApi['toolkits']['bindings'] =
  makeFunctionReference('toolkits:bindings')

const component: ToolkitBindingsApi['toolkits']['component'] =
  makeFunctionReference('toolkits:component')

const probeConnection:
  ToolkitBindingsApi['mcpCatalogs']['testToolkitConnection'] =
    makeFunctionReference('mcpCatalogs:testToolkitConnection')

type Feedback = {
  serverId: string
  message: string
  error?: boolean
}

export function useToolkitBindings(toolkitId: Id<'toolkits'>) {
  const servers = useQuery(bindings, { toolkitId })
  const configure = useMutation(component)
  const testConnection = useMutation(probeConnection)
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

  function save(args: FunctionArgs<typeof component>) {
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
