import { normalizeToolSelection, selectedBuiltinTools } from './tool-capabilities'
import { mcpToolName } from './types/mcp'

type McpToolServer = { id: string; recordId?: string; label: string }

type McpToolIdentity = { name: string; nameOverride?: string }

export function mcpToolSelectionKey(
  server: Pick<McpToolServer, 'id' | 'recordId'>,
  tool: McpToolIdentity,
) {
  return `mcp_tool:${JSON.stringify([server.recordId ?? server.id, tool.name])}`
}

export type ToolSelectionOption = { name: string; selectionKey?: string }

/** Removes saved MCP choices blocked by selected built-in capabilities. */
export function clearBlockedMcpSelections(
  selection: readonly string[],
  options: readonly ToolSelectionOption[],
) {
  const builtins = new Set(selectedBuiltinTools(selection))
  const selected = new Set(normalizeToolSelection(selection))
  for (const { name, selectionKey } of options) {
    if (selectionKey && builtins.has(name)) selected.delete(selectionKey)
  }
  return [...selected]
}

const executionPrefix = 'mcp_call:'

/** Binds the provider alias to the exact selected server and tool. */
export function directMcpExecutionName(
  server: McpToolServer,
  tool: McpToolIdentity,
) {
  const name = mcpToolName(server, tool)
  const key = mcpToolSelectionKey(server, tool)
  return `${executionPrefix}${name}:${key}`
}

/** Recovers the original provider alias from an MCP execution name. */
export function mcpExecutionAlias(name: string) {
  const end = executionAliasEnd(name)
  return end === undefined ? undefined : name.slice(executionPrefix.length, end)
}

export function mcpExecutionSelectionKey(name: string) {
  const end = executionAliasEnd(name)
  return end === undefined ? undefined : name.slice(end + 1)
}

function executionAliasEnd(name: string) {
  if (!name.startsWith(executionPrefix)) return undefined
  const end = name.indexOf(':', executionPrefix.length)
  if (end > executionPrefix.length) return end
}
