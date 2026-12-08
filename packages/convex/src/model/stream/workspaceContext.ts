import { directMcpExecutionName } from '@cv/core/mcp-tool-selection'
import { contextDependencies } from '@cv/core/tool-context'
import * as ToolNames from '@cv/core/tool-names'

import { minRole } from '../../lib/roles'
import { canCallMcpServer, isMcpServerSelected } from '../mcp/toolPolicy'
import type { Session } from '../session/types'
import { enabledMcpServers } from '../tool/settings'
import type { StreamContext } from './types'

/** Finds the tools that can use the chat's scoped filesystem paths. */
export function workspacePathTools(
  data: StreamContext,
  names: readonly string[],
) {
  const builtins = contextDependencies('workspace', names)
  if (builtins.length) return builtins
  if (!data.mcpServers?.length || !minRole(data.invoker.role, 'admin')) {
    return []
  }

  const localTools = new Set<string>()
  for (const server of enabledMcpServers(data.mcpServers)) {
    if (
      server.transport !== 'stdio'
      || !isMcpServerSelected(data.agent, server)
    ) continue

    localTools.add(ToolNames.MCP_PROTOCOL_TOOL_NAME)
    if (canCallMcpServer(data.agent, server)) {
      localTools.add(ToolNames.CALL_MCP_TOOL_NAME)
    }
    if (!server.toolkitId) {
      for (const tool of server.tools ?? []) {
        localTools.add(directMcpExecutionName(server, tool))
      }
    }
  }
  return names.filter((name) => localTools.has(name))
}

export function buildWorkspaceNoteContent(
  workspace?: Session['workspace'],
  taskDirectory?: string,
) {
  const lines: string[] = []
  const project = workspace && !workspace.agentOnly && !workspace.sessionOnly
    ? workspace
    : undefined

  if (workspace?.agentHome) {
    lines.push('Use `agent://` for long-term, cross-session storage.')
  }
  lines.push(
    'Prefer `session://` for temporary storage specific to this session.',
  )
  if (!project) {
    lines.push('Built-in file tools resolve relative paths under `session://`.')
  }
  if (taskDirectory) {
    lines.push(
      `Use \`tasks/${taskDirectory}/\` under the session root for your task files.`,
    )
  }

  if (project) lines.push(...linkedSources(project))
  return lines.join('\n')
}

function linkedSources(workspace: NonNullable<Session['workspace']>) {
  const sources = new Set(workspace.sources?.map((source) => source.path))
  sources.delete(workspace.path)

  return [
    `Linked source directories for "${workspace.label}"`,
    `- Primary source (\`workspace://\`) — ${workspace.path}`,
    ...Array.from(sources, (source) => `- ${source}`),
  ]
}
