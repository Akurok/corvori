import { mcpToolSelectionKey } from '@cv/core/mcp-tool-selection'
import { isToolInfrastructureName, selectedBuiltinTools } from '@cv/core/tool-capabilities'
import { type McpServer, type McpToolMeta, mcpToolName } from '@cv/core/types'
import { mcpServerSelection } from '@cv/core/types/mcp-catalog'

/** Checks the direct selection independently of server-wide broker access. */
export function canCallDirectMcpTool(
  selection: ReadonlySet<string>,
  builtinNames: ReadonlySet<string>,
  server: McpServer,
  tool: McpToolMeta,
) {
  if (tool.enabled === false || tool.diagnostic) return false
  const name = mcpToolName(server, tool)
  if (
    tool.nameClash || isToolInfrastructureName(name) || builtinNames.has(name)
  ) return false
  return selection.has(mcpToolSelectionKey(server, tool))
}

/** Applies server selection and per-target restrictions equally to broker and direct calls. */
export function isMcpToolSelected(
  agent: { tools?: string[] },
  server: McpServer,
  tool: McpToolMeta,
) {
  if (!server.enabled) return false
  if (tool.enabled === false || tool.diagnostic) return false
  if (server.toolkitId) return server.brokerEnabled === true
  if (
    server.brokerEnabled === true
    && agent.tools?.includes(mcpServerSelection(server))
  ) return true
  return canCallDirectMcpTool(
    new Set(agent.tools),
    new Set(selectedBuiltinTools(agent.tools)),
    server,
    tool,
  )
}

/** Allows schema inspection for selected tools even when compilation disabled execution. */
export function canReadMcpTool(
  agent: { tools?: string[] },
  server: McpServer,
  tool: McpToolMeta,
) {
  return isMcpToolSelected(agent, server, { ...tool, diagnostic: undefined })
}

/** Allows protocol access only through an explicitly selected server or tool. */
export function isMcpServerSelected(
  agent: { tools?: string[] },
  server: McpServer,
) {
  if (!server.enabled) return false
  if (server.toolkitId) return server.brokerEnabled === true
  if (
    server.brokerEnabled && agent.tools?.includes(mcpServerSelection(server))
  ) return true
  return !!server.tools?.some((tool) => isMcpToolSelected(agent, server, tool))
}

/** Checks for an available tool or a server that can discover its own tools. */
export function canCallMcpServer(
  agent: { tools?: string[] },
  server: McpServer,
) {
  return !server.catalogId
    || !!server.tools?.some((tool) => isMcpToolSelected(agent, server, tool))
}
