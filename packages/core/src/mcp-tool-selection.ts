import { isReservedToolName, normalizeToolSelection, selectedBuiltinTools } from './tool-capabilities'
import { mcpToolName } from './types/mcp'

type McpToolServer = { id: string; recordId?: string; label: string }

type McpToolIdentity = { name: string; nameOverride?: string }

export function mcpToolSelectionKey(
  server: Pick<McpToolServer, 'id' | 'recordId'>,
  tool: McpToolIdentity,
) {
  return `mcp_tool:${JSON.stringify([server.recordId ?? server.id, tool.name])}`
}

export function isDirectMcpToolSelected(
  selection: ReadonlySet<string>,
  server: McpToolServer,
  tool: McpToolIdentity,
) {
  const name = mcpToolName(server, tool)
  return selection.has(mcpToolSelectionKey(server, tool))
    || (!isReservedToolName(name) && selection.has(name))
}

export function isMcpToolSelectionKey(key: string) {
  return key.startsWith('mcp_tool:')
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

/** Resolves legacy aliases for the rows being displayed or explicitly toggled. */
export function upgradeLegacyMcpSelections(
  selection: readonly string[],
  options: readonly ToolSelectionOption[],
) {
  const selected = new Set(selection)
  for (const { name, selectionKey } of options) {
    if (selectionKey && !isReservedToolName(name) && selected.delete(name)) {
      selected.add(selectionKey)
    }
  }
  return [...selected]
}

const executionPrefix = 'mcp_call:'

function mcpExecutionName(alias: string, selectionKey: string) {
  return `${executionPrefix}${alias}:${selectionKey}`
}

export function directMcpExecutionName(
  selection: ReadonlySet<string>,
  server: McpToolServer,
  tool: McpToolIdentity,
) {
  const name = mcpToolName(server, tool)
  const key = mcpToolSelectionKey(server, tool)
  return selection.has(key) ? mcpExecutionName(name, key) : name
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
