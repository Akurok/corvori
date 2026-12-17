import { useCachedQuery } from '@/hooks/convex-cache'
import { api } from '@cv/convex/_generated/api'
import { minRole } from '@cv/convex/lib/roles'
import * as ToolNames from '@cv/core/tool-names'

import { useUserProfile } from './profile'

export function useTools() {
  const tools = useCachedQuery(api.tools.list)
  return {
    tools: tools ?? [],
    isLoading: tools === undefined,
  }
}

export function useIsWorkspaceAdmin(): boolean {
  const { tools } = useTools()
  return tools.some((tool) =>
    tool.category !== 'mcp' && tool.name === ToolNames.SHELL_TOOL_NAME
  )
}

export function useIsAdmin(): boolean {
  const profile = useUserProfile()
  return minRole(profile?.role, 'admin')
}
