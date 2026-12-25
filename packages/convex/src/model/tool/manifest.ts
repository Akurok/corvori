import { directMcpExecutionName, mcpExecutionAlias } from '@cv/core/mcp-tool-selection'
import { selectedBuiltinTools, TOOL_CAPABILITIES } from '@cv/core/tool-capabilities'
import * as ToolNames from '@cv/core/tool-names'
import { mcpToolDescription, mcpToolName } from '@cv/core/types'
import { MCP_MANIFEST_VERSION } from '@cv/core/types/mcp-catalog'
import type { Infer } from 'convex/values'

import type { Doc } from '../../_generated/dataModel'
import { minRole, type Role } from '../../lib/roles'
import type { toolDefinitionValidator, toolkitContextValidator } from '../../validators/tools'
import type { SpawnableAgent } from '../agent/subagents'
import { canCallDirectMcpTool, canCallMcpServer, isMcpServerSelected } from '../mcp/toolPolicy'
import type { Session } from '../session/types'
import { enabledMcpServers, normalizeWebSearchInstances, type ToolResources } from './settings'

/**
 * The cached shape of a session's tool set the provider sees.
 * Deliberately excludes anything behavioral.
 */
export type ToolDefinition = Infer<typeof toolDefinitionValidator>
export type ToolkitContext = Infer<typeof toolkitContextValidator>

export type ToolManifest = {
  toolkits?: ToolkitContext[]
  contextId?: string
  definitions?: ToolDefinition[]
  version?: number
  /** Exact tool names, in the order they are sent. */
  names: string[]
  /** Agent roster baked into the task tool description. */
  taskRoster?: string
  documentDelegation?: boolean
  /** Shell used to execute commands. Absent only on sidecar errors. */
  shell?: string
  /** External MCP metadata, keyed by name. */
  mcp?: McpManifestEntry[]
}

export type McpManifestEntry = {
  /** Execution identity containing the provider alias and exact MCP target. */
  name: string
  /** Settings row id, used to look the server up at call time. */
  serverId: string
  /** Tool name as the external server knows it. */
  toolName: string
  /** Tool description. */
  description?: string
  /** Serialized JSON Schema; Convex rejects `$`-prefixed object keys. */
  inputSchema?: string
  /** Full output schema used internally for validation, never sent to the provider. */
  definitionRef?: string
  diagnostic?: string
}

export type ToolAvailability = {
  memories?: boolean
  skills?: boolean
  storedMcpOutput?: boolean
}

export type ManifestInput = {
  toolkitContext?: ToolkitContext[]
  agent: Pick<Doc<'agents'>, 'tools' | 'shell'>
  invoker: Pick<Doc<'users'>, 'role'>
  session: Pick<
    Session,
    'workspace' | 'parent' | 'mode' | 'documentId' | 'documentTargets'
  >
  resources: ToolResources
  spawnableAgents: SpawnableAgent[]
  /** The owner's settings, for the fields the agent may override. */
  settings?: Pick<Doc<'settings'>, 'shell'> | null
  /** What an unconfigured shell resolves to on the sidecar's host. */
  defaultShell?: string
  availability?: ToolAvailability
}

function resolveShell(data: ManifestInput): string | undefined {
  const shell = data.agent.shell || data.settings?.shell || data.defaultShell
  return shell || undefined
}

/** Builds the roster block appended to the task tool description. */
export function buildTaskRoster(spawnable: SpawnableAgent[]): string {
  return spawnable
    .map(
      (agent) => `- ${agent.name}${agent.description ? `: ${agent.description}` : ''}`,
    )
    .join('\n')
}

/**
 * Resolves current tool eligibility. The initial provider shape is captured separately.
 */
export function resolveToolManifest(data: ManifestInput): ToolManifest {
  if (data.session.documentTargets) {
    return {
      version: MCP_MANIFEST_VERSION,
      names: [...ToolNames.DOCUMENT_TOOLS],
    }
  }
  const admin = minRole(data.invoker.role as Role | undefined, 'admin')
  const selected = new Set(data.agent.tools ?? [])

  const servers = enabledMcpServers(data.resources.mcpServers).filter(
    (server) => server.transport !== 'stdio' || admin,
  )
  const authorized = servers.filter((server) => isMcpServerSelected(data.agent, server))
  const canCall = authorized.some((server) => canCallMcpServer(data.agent, server))

  const eligible = (name: string) =>
    builtinEligible(name, data, authorized.length > 0, canCall)

  const names: string[] = []
  for (const capability of TOOL_CAPABILITIES) {
    if (!selected.has(capability.name)) continue
    if ('requiresAdmin' in capability && !admin) continue
    names.push(...capability.tools.filter(eligible))
  }

  const delegate = selected.has(ToolNames.SEARCH_DOCUMENTS_TOOL_NAME)
    && !data.session.parent
  if (data.session.documentId) {
    if (!names.includes(ToolNames.SEARCH_DOCUMENTS_TOOL_NAME)) {
      names.push(ToolNames.SEARCH_DOCUMENTS_TOOL_NAME)
    }
    names.push(...ToolNames.DOCUMENT_TOOLS)
  }
  const mcp = directMcpEntries(data, servers)
  names.push(...mcp.map((entry) => entry.name))
  const roster = names.includes(ToolNames.TASK_TOOL_NAME)
    ? [
      buildTaskRoster(data.spawnableAgents),
      delegate
        ? '- document: supply document_ids from search_documents and a self-contained request. Only set capture for one explicitly requested new note or task.'
        : '',
    ].filter(Boolean).join('\n')
    : undefined
  const shell = names.includes(ToolNames.SHELL_TOOL_NAME)
    ? resolveShell(data)
    : undefined

  return {
    version: MCP_MANIFEST_VERSION,
    ...(data.toolkitContext?.length && {
      toolkits: data.toolkitContext,
    }),
    names,
    ...(roster && { taskRoster: roster }),
    ...(roster && delegate && { documentDelegation: true }),
    ...(shell && { shell }),
    ...(mcp.length && { mcp }),
  }
}

/** Applies resource requirements after expanding an explicitly selected capability. */
function builtinEligible(
  name: string,
  data: ManifestInput,
  hasServer: boolean,
  canCall: boolean,
) {
  const subagent = !!data.session.parent
  if (ToolNames.isMemoryTool(name)) return !!data.availability?.memories
  switch (name) {
    case ToolNames.ASK_TOOL_NAME:
    case ToolNames.YIELD_TOOL_NAME:
      return !subagent
    case ToolNames.WRITE_PLAN_TOOL_NAME:
    case ToolNames.EDIT_PLAN_TOOL_NAME:
      return !subagent && data.session.mode === 'plan'
    case ToolNames.SEND_MESSAGE_TOOL_NAME:
    case ToolNames.TASK_TOOL_NAME:
      return !subagent
        && (data.spawnableAgents.length > 0
          || data.agent.tools?.includes(ToolNames.SEARCH_DOCUMENTS_TOOL_NAME) === true)
    case ToolNames.WEB_SEARCH_TOOL_NAME:
      return (
        normalizeWebSearchInstances(data.resources.settings?.webSearchInstances)
          .length > 0
      )
    case ToolNames.SEARCH_MCP_TOOLS_NAME:
    case ToolNames.MCP_PROTOCOL_TOOL_NAME:
      return hasServer
    case ToolNames.CALL_MCP_TOOL_NAME:
      return canCall
    case ToolNames.READ_MCP_OUTPUT_TOOL_NAME:
      return hasServer || !!data.availability?.storedMcpOutput
    case ToolNames.LIST_SKILLS_TOOL_NAME:
    case ToolNames.READ_SKILL_TOOL_NAME:
      return !!data.availability?.skills
    default:
      return true
  }
}

/** Captures only individually selected standalone tools without shadowing built-ins. */
function directMcpEntries(
  data: ManifestInput,
  servers: ReturnType<typeof enabledMcpServers>,
) {
  const selected = new Set(data.agent.tools ?? [])
  const builtins = new Set(selectedBuiltinTools(data.agent.tools))
  const seen = new Set<string>()
  const entries: McpManifestEntry[] = []
  for (const server of servers) {
    if (server.toolkitId) continue
    for (const meta of server.tools ?? []) {
      const alias = mcpToolName(server, meta)
      if (seen.has(alias)) continue
      seen.add(alias)
      if (!canCallDirectMcpTool(selected, builtins, server, meta)) continue
      entries.push({
        name: directMcpExecutionName(server, meta),
        serverId: server.id,
        toolName: meta.name,
        description: meta.definitionRef
          ? meta.descriptionOverride
          : mcpToolDescription(meta),
        inputSchema: meta.inputSchema,
        definitionRef: meta.definitionRef,
        diagnostic: meta.diagnostic,
      })
    }
  }
  return entries
}

/** Returns the provider-visible name of a built-in or direct MCP tool. */
export function providerToolName(name: string) {
  return mcpExecutionAlias(name) ?? name
}

export function findToolName(manifest: ToolManifest, alias: string) {
  return manifest.names.find(name => providerToolName(name) === alias)
}

/** Compares callable contracts, including description changes that need new guidance. */
export function sameDefinition(
  previous: ToolDefinition | undefined,
  next: ToolDefinition | undefined,
): boolean {
  return (
    !!previous
    && !!next
    && previous.name === next.name
    && previous.definitionRef === next.definitionRef
    && previous.description === next.description
    && previous.inputSchema === next.inputSchema
  )
}
