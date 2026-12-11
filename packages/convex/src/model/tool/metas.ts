import { mcpToolSelectionKey } from '@cv/core/mcp-tool-selection'
import { isToolInfrastructureName, TOOL_CAPABILITIES } from '@cv/core/tool-capabilities'
import { mcpToolDescription, mcpToolName } from '@cv/core/types'
import { mcpServerSelection } from '@cv/core/types/mcp-catalog'

import type { AuthQueryCtx } from '../../functions'
import { minRole } from '../../lib/roles'
import { resolve as resolveMcpServers } from '../mcp/servers'
import type { ToolMeta } from './context'
import { enabledMcpServers } from './settings'

/** These are what the user sees in the UI */
export const TOOL_METAS = TOOL_CAPABILITIES

export type ToolName = (typeof TOOL_METAS)[number]['name']

export async function listTools(ctx: AuthQueryCtx): Promise<ToolMeta[]> {
  const builtin: ToolMeta[] = minRole(ctx.role, 'admin')
    ? [...TOOL_METAS]
    : TOOL_METAS.filter((t) => !('requiresAdmin' in t && t.requiresAdmin))

  const servers = await resolveMcpServers(ctx, ctx.userId)
  const external: ToolMeta[] = []
  for (const server of enabledMcpServers(servers)) {
    if (server.transport === 'stdio' && !minRole(ctx.role, 'admin')) continue
    if (server.brokerEnabled) {
      external.push({
        name: mcpServerSelection(server),
        label: `${server.label} (MCP broker)`,
        description: `Search and call enabled tools from ${server.label}.`,
        category: 'mcp',
      })
    }
    for (const meta of server.tools ?? []) {
      if (meta.enabled === false || meta.diagnostic || meta.nameClash) continue
      const name = mcpToolName(server, meta)
      if (server.brokerEnabled || isToolInfrastructureName(name)) continue
      external.push({
        name,
        selectionKey: mcpToolSelectionKey(server, meta),
        description: mcpToolDescription(meta),
        category: 'mcp',
      })
    }
  }

  return [...builtin, ...external]
}
