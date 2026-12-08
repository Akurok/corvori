import {
  directMcpExecutionName,
  isMcpToolSelectionKey,
  mcpExecutionSelectionKey,
} from '@cv/core/mcp-tool-selection'
import {
  TOOL_CAPABILITIES,
  isReservedToolName,
  selectedBuiltinTools,
} from '@cv/core/tool-capabilities'

import type { Doc, Id } from '../../_generated/dataModel'
import type { QueryCtx } from '../../_generated/server'
import { minRole } from '../../lib/roles'
import { resolve } from '../mcp/servers'
import { canCallDirectMcpTool } from '../mcp/toolPolicy'
import { enabledMcpServers } from './settings'

/** Reads current capability choices for mode and delegation lifecycle decisions. */
export async function sessionToolNames(
  ctx: QueryCtx,
  _sessionId: Id<'sessions'>,
  agent: Doc<'agents'>,
  invokerId: Id<'users'>,
) {
  const user = await ctx.db.get(invokerId)
  const admin = minRole(user?.role, 'admin')
  const selected = agent.tools?.filter((name) => {
    const row = TOOL_CAPABILITIES.find((row) => row.name === name)
    return row && (!('requiresAdmin' in row) || admin)
  })
  const external =
    agent.tools?.filter(
      (name) => !isReservedToolName(name) && !name.startsWith('mcp_server:')
        && !isMcpToolSelectionKey(name),
    ) ?? []
  return [...selectedBuiltinTools(selected), ...external]
}

/** Rechecks the exact MCP target before a pending approval can be remembered. */
export async function sessionToolEnabled(
  ctx: QueryCtx,
  sessionId: Id<'sessions'>,
  agent: Doc<'agents'>,
  invokerId: Id<'users'>,
  name: string,
) {
  const key = mcpExecutionSelectionKey(name)
  if (!key) {
    return (await sessionToolNames(ctx, sessionId, agent, invokerId)).includes(name)
  }
  const selection = new Set(agent.tools)
  if (!selection.has(key)) return false

  const user = await ctx.db.get(invokerId)
  const admin = minRole(user?.role, 'admin')
  const builtins = new Set(selectedBuiltinTools(agent.tools))
  const servers = enabledMcpServers(await resolve(ctx, agent.ownerId))
  return servers.some(server => {
    if (server.toolkitId || (!admin && server.transport === 'stdio')) return false
    return server.tools?.some(tool =>
      directMcpExecutionName(selection, server, tool) === name
      && canCallDirectMcpTool(selection, builtins, server, tool),
    )
  })
}
