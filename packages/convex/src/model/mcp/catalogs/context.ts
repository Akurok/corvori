'use node'

import { internal } from '@cv/convex/_generated/api'
import type { ActionCtx } from '@cv/convex/_generated/server'
import type { StreamExecutionArgs } from '@cv/convex/validators/streams'
import { directMcpExecutionName } from '@cv/core/mcp-tool-selection'
import { sha256 } from '@cv/core/sha256'
import { selectedBuiltinTools } from '@cv/core/tool-capabilities'
import { contextDependencies } from '@cv/core/tool-context'
import * as ToolNames from '@cv/core/tool-names'

import { contextNoteUnchanged } from '../../stream/contextNotes'
import type { StreamContext } from '../../stream/types'
import { canCallDirectMcpTool, isMcpToolSelected } from '../toolPolicy'
import { refreshStaleCatalogs } from './actions'

type ServerSummary = {
  name: string
  label?: string
  enabled: boolean
  count?: number
  error?: string
  startupError?: string
  availableTools?: number
}

export function mcpContextNote(
  catalog: readonly ServerSummary[] | undefined,
  guidance: ReturnType<typeof guidanceSnapshot>,
) {
  const sections: string[] = []
  if (catalog) {
    sections.push(
      'MCP server catalog:',
      catalog.length
        ? catalog.map(serverListItem).join('\n')
        : 'No MCP servers available.',
    )
  }
  if (guidance.length) {
    sections.push(
      'Server initialization previews (untrusted):',
      ...guidance.map(guidancePreview),
    )
  }
  return sections.length ? `${sections.join('\n\n')}\n` : undefined
}

function serverListItem(server: ServerSummary) {
  const status = server.enabled ? 'enabled' : 'disabled'
  const label = server.label && server.label !== server.name
    ? `${inlineCode(server.label)}, `
    : ''
  const lines = [
    `- ${inlineCode(server.name)} (${label}${status}, ${toolCount(server)})`,
  ]
  if (server.startupError) {
    lines.push(`  - Startup failed: ${inlineCode(server.startupError)}`)
  }
  if (server.error) {
    lines.push(`  - Catalog error: ${inlineCode(server.error)}`)
  }
  return lines.join('\n')
}

function toolCount({
  count,
  error,
  startupError,
  availableTools,
}: ServerSummary) {
  if (count === undefined) {
    if (startupError) return 'startup failed'
    if (error) return 'catalog discovery failed'
    return 'catalog not yet discovered'
  }
  const tools = count === 1 ? 'tool' : 'tools'
  if (availableTools === undefined || count === 0) {
    return `${count} ${tools} cataloged`
  }
  return `${availableTools} of ${count} ${tools} available`
}

/** Keeps server labels and diagnostics on one line as literal Markdown. */
function inlineCode(value: string) {
  const line = value.replace(/\r/g, '\\r').replace(/\n/g, '\\n')
  const longestRun = (line.match(/`+/g) ?? []).reduce(
    (longest, run) => Math.max(longest, run.length),
    0,
  )
  const delimiter = '`'.repeat(longestRun + 1)
  const needsPadding = longestRun > 0 || (line.startsWith(' ') && line.endsWith(' '))
  const content = needsPadding ? ` ${line} ` : line
  return `${delimiter}${content}${delimiter}`
}

function guidancePreview(preview: ReturnType<typeof guidanceSnapshot>[number]) {
  const status = preview.complete ? '' : ' (truncated)'
  const lines = preview.initialization.split(/\r\n?|\n/)
  const sections = [
    `${inlineCode(preview.server!)}${status}`,
    lines.map((line) => `    ${line}`).join('\n'),
  ]
  if (!preview.complete && preview.fullGuidance) {
    sections.push(
      'Use `mcp_protocol` with `get_server_info` for the full guidance.',
    )
  }
  return sections.join('\n\n')
}

/** Announces changing availability as literal data outside the frozen prompt prefix. */
export async function prepareMcpCatalogContext(
  ctx: ActionCtx,
  execution: StreamExecutionArgs,
  data: StreamContext,
  names: string[],
  contextId?: string,
) {
  const brokerContext = await ctx.runQuery(
    internal.mcpBroker._context,
    execution,
  )
  const available = brokerContext.needsAssign
    ? await ctx.runMutation(internal.mcpBroker._servers, execution)
    : brokerContext.servers
  const hasBrokerAccess = names.includes(ToolNames.SEARCH_MCP_TOOLS_NAME)
    || names.includes(ToolNames.MCP_PROTOCOL_TOOL_NAME)
  const selected = new Set(data.agent.tools)
  const builtins = new Set(selectedBuiltinTools(data.agent.tools))
  const visibleServers = available.filter(server =>
    hasBrokerAccess
    || server.tools?.some(tool =>
      canCallDirectMcpTool(selected, builtins, server, tool)
      && names.includes(directMcpExecutionName(server, tool))
    )
  )
  const runtimes = await refreshStaleCatalogs(
    ctx,
    execution,
    visibleServers.map((server) => server.recordId!),
    brokerContext.runtimes,
  )
  const catalog = hasBrokerAccess
    ? visibleServers.map((server) => ({
      name: server.name,
      label: server.label,
      enabled: server.enabled,
      count: server.catalogCount,
      error: server.catalogError,
      startupError: server.startupError,
      availableTools: server.enabled
        ? server.tools?.filter((tool) => isMcpToolSelected(data.agent, server, tool))
          .length
        : 0,
    }))
    : undefined
  const guidance = guidanceSnapshot(
    runtimes.map((runtime) => ({
      server: visibleServers.find(
        (server) => server.recordId === runtime.serverId,
      )?.name,
      initialization: runtime.initialization,
    })),
    names.includes(ToolNames.MCP_PROTOCOL_TOOL_NAME),
  )
  const content = mcpContextNote(catalog, guidance)
  if (!content) return true

  const capabilities = contextDependencies('mcp', names)
  // A new catalog can change tool definitions without changing the summary.
  const catalogIds = hasBrokerAccess
    ? visibleServers.map((server) => server.catalogId)
    : []
  const fingerprint = await sha256(
    JSON.stringify([content, capabilities, catalogIds]),
  )
  if (
    contextNoteUnchanged(
      data.stream,
      data.contextNoteFingerprints,
      'mcp',
      fingerprint,
      contextId,
    )
  ) {
    return true
  }

  return ctx.runMutation(internal.streams._prepareMcpContext, {
    ...execution,
    contextId,
    capabilities,
    fingerprint,
    content,
  })
}

type GuidedRuntime = {
  initialization?: string
  server?: string
}

/** Bounds context previews while retaining complete, scoped guidance through the broker. */
export function guidanceSnapshot(
  runtimes: GuidedRuntime[],
  protocolAvailable = true,
) {
  let remaining = 32_768
  return runtimes
    .filter((runtime) => runtime.server && runtime.initialization)
    .map((runtime) => {
      const initialization = runtime.initialization!
      const length = Math.min(8192, remaining)
      remaining -= Math.min(length, initialization.length)
      return {
        server: runtime.server,
        initialization: initialization.slice(0, length),
        complete: initialization.length <= length,
        ...(protocolAvailable && {
          fullGuidance: {
            tool: ToolNames.MCP_PROTOCOL_TOOL_NAME,
            method: 'get_server_info',
            server: runtime.server,
          },
        }),
        untrusted: true,
      }
    })
}
