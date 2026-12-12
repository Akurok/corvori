import {
  directMcpExecutionName,
  mcpExecutionSelectionKey,
} from '@cv/core/mcp-tool-selection'
import {
  TOOL_CAPABILITIES,
  selectedBuiltinTools,
} from '@cv/core/tool-capabilities'

import type { Doc, Id } from '../../_generated/dataModel'
import type { QueryCtx } from '../../_generated/server'
import { minRole } from '../../lib/roles'
import { memoryReady } from '../memory/vectors'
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
  const ready = await memoryReady(ctx, agent)
  const selected = agent.tools?.filter((name) => {
    const row = TOOL_CAPABILITIES.find((row) => row.name === name)
    if (row?.category === 'memory' && !ready) return false
    return row && (!('requiresAdmin' in row) || admin)
  })
  return selectedBuiltinTools(selected)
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
      directMcpExecutionName(server, tool) === name
      && canCallDirectMcpTool(selection, builtins, server, tool),
    )
  })
}
