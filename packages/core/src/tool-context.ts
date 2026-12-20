import { isContextNote } from './context-notes'
import { BUILTIN_TOOL_NAMES, hasSessionFileTools, SESSION_FILE_TOOL_NAMES } from './tool-capabilities'
import * as ToolNames from './tool-names'
import { MCP_BROKER_TOOLS } from './types/mcp-catalog'

export type ToolContextType = 'workspace' | 'skills' | 'mcp'
export const TOOL_CONTEXT_POLICY_VERSION = 7

/** Captures only the tools on which this automatic context depends. */
export function contextDependencies(
  type: ToolContextType,
  names: readonly string[],
) {
  if (type === 'workspace') {
    return names.filter((name) => SESSION_FILE_TOOL_NAMES.some((tool) => tool === name))
  }
  if (type === 'skills') {
    return names.filter((name) =>
      [ToolNames.LIST_SKILLS_TOOL_NAME, ToolNames.READ_SKILL_TOOL_NAME]
        .includes(name)
    )
  }
  return names
    .filter(
      (name) =>
        !BUILTIN_TOOL_NAMES.includes(name)
        || MCP_BROKER_TOOLS.includes(name as (typeof MCP_BROKER_TOOLS)[number]),
    )
    .sort()
}

export function contextEnabled(
  type: ToolContextType,
  names: readonly string[],
) {
  if (type === 'workspace') return hasSessionFileTools(names)
  if (type === 'skills') return names.includes(ToolNames.LIST_SKILLS_TOOL_NAME)
  return contextDependencies('mcp', names).some(
    (name) => name !== ToolNames.READ_MCP_OUTPUT_TOOL_NAME,
  )
}

type AutomaticNote = {
  type?: string
  sender: { id: string }
  extra?: object
}

/** Filters automatic feature notes without changing stored history. */
export function canReplayToolContext(
  note: AutomaticNote,
  names: readonly string[],
  agentId: string,
  version = 1,
  contextId?: string,
  hasWorkspacePaths = hasSessionFileTools(names),
) {
  if (
    note.type === 'sandbox'
    && (!names.includes(ToolNames.SHELL_TOOL_NAME) || note.sender.id !== agentId)
  ) {
    return false
  }
  if (
    note.type === 'workspace'
    && note.extra
    && 'sessionFiles' in note.extra
    && note.extra.sessionFiles
    && !hasWorkspacePaths
  ) {
    return false
  }
  if (contextId && note.type !== 'mode' && isContextNote(note.type)) {
    return (
      note.sender.id === agentId
      && !!note.extra
      && 'contextId' in note.extra
      && note.extra.contextId === contextId
    )
  }
  if (!['workspace', 'skills', 'mcp'].includes(note.type ?? '')) {
    return true
  }
  if (version < TOOL_CONTEXT_POLICY_VERSION) {
    return note.type !== 'mcp' || note.sender.id === agentId
  }
  if (note.sender.id !== agentId) {
    return false
  }

  const dependencies = note.extra && 'capabilities' in note.extra
    ? note.extra.capabilities
    : undefined

  if (!Array.isArray(dependencies) || !dependencies.length) return false
  if (note.type === 'workspace' && !hasWorkspacePaths) return false
  if (
    note.type === 'skills' && !names.includes(ToolNames.LIST_SKILLS_TOOL_NAME)
  ) return false

  return dependencies.every(
    (name) => typeof name === 'string' && names.includes(name),
  )
}
