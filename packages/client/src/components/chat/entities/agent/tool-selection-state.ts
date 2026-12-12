import type { ToolMetadata } from '@/lib/chat'
import { clearBlockedMcpSelections } from '@cv/core/mcp-tool-selection'
import { selectedBuiltinTools, toggleToolSelection, TOOL_CAPABILITIES } from '@cv/core/tool-capabilities'

const externalWarning =
  'Tool name clashes with a built-in tool. Either rename this tool or disable the built-in one to enable it.'
const builtinWarning =
  'Tool name clashes with an enabled MCP tool. Disable or rename the MCP tool to enable this one.'

export type ToolSelectionRow = ToolMetadata & { warning?: string }

export function selectionName(tool: ToolMetadata) {
  return tool.selectionKey ?? tool.name
}

export function toolSelectionState(
  selection: readonly string[],
  available: readonly ToolMetadata[],
) {
  const choices = clearBlockedMcpSelections(selection, available)
  const enabled = new Set(choices)
  const builtinNames = new Set(selectedBuiltinTools(selection))
  const externalNames = new Set(
    available.filter(tool => tool.selectionKey && enabled.has(tool.selectionKey))
      .map(tool => tool.name),
  )
  const builtinTools: ToolSelectionRow[] = available
    .filter(tool => tool.category !== 'mcp')
    .filter(tool =>
      tool.name !== 'search_documents' || import.meta.env?.VITE_DOCUMENTS === 'true'
    )
    .map(tool => ({
      ...tool,
      warning: TOOL_CAPABILITIES.find(capability => capability.name === tool.name)
          ?.tools.some(name => externalNames.has(name))
        ? builtinWarning
        : undefined,
    }))
  const mcpTools: ToolSelectionRow[] = available
    .filter(tool => tool.category === 'mcp')
    .map(tool => ({
      ...tool,
      warning: tool.selectionKey && builtinNames.has(tool.name)
        ? externalWarning
        : undefined,
    }))
  return { choices, enabled, builtinTools, mcpTools }
}

/** Returns an updated selection enabling a built-in tool, or null when unavailable or blocked. */
export function enableBuiltinTool(
  name: string,
  state: ReturnType<typeof toolSelectionState>,
  available: readonly ToolMetadata[],
): string[] | null {
  const row = state.builtinTools.find((tool) => tool.name === name)
  if (!row || row.warning || state.enabled.has(name)) return null
  return toggleToolSelection(
    state.choices,
    [selectionName(row)],
    available.map((tool) => ({ name: selectionName(tool) })),
  )
}
