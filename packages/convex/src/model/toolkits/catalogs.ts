import { toolkitRequiresChat } from '@cv/core/types/toolkit'

import { internal } from '../../_generated/api'
import type { MutationCtx } from '../../_generated/server'
import { error } from '../../errors'
import { type AuthMutationCtx, requireRole } from '../../functions'
import { minRole } from '../../lib/roles'
import type { McpCatalogBeginArgs, ToolkitCatalogProbeArgs } from '../../validators/mcpCatalogs'
import { beginRefresh, ownedServer } from '../mcp/catalogs/records'

/** Schedules a connection test for an enabled, owned toolkit server. */
export async function testConnection(
  ctx: AuthMutationCtx,
  args: McpCatalogBeginArgs,
) {
  requireRole(ctx.role, 'admin')
  const server = await ownedServer(ctx, args.serverId)
  if (!server.toolkitId) error('Toolkit server not found', 404)

  const toolkit = await ctx.db.get(server.toolkitId)
  if (toolkit?.status !== 'ready') {
    error('Refresh the toolkit manifest first', 409)
  }
  if (!server.enabled) {
    error('Enable the server before testing it', 409)
  }
  if (toolkitRequiresChat(server)) { // dprint-ignore
    error('Test this server from a chat with the required filesystem roots', 409)
  }
  if (server.pendingCatalogId) {
    return
  }

  const catalogId = await beginRefresh(ctx, server)
  await ctx.scheduler.runAfter(0, internal.actions.mcpCatalogs._probe, {
    catalogId,
  })
}

/** Reserves the initial settings probe only for the linked manifest revision. */
export async function beginProbe(
  ctx: MutationCtx,
  args: ToolkitCatalogProbeArgs,
) {
  const server = await ctx.db.get(args.serverId)
  if (!server?.toolkitId || !server.enabled) return
  if (server.catalogId || server.pendingCatalogId || server.catalogError) return
  if (toolkitRequiresChat(server)) return

  const toolkit = await ctx.db.get(server.toolkitId)
  if (
    toolkit?.status !== 'ready'
    || toolkit.revision !== args.toolkitRevision
  ) return

  const owner = await ctx.db.get(server.ownerId)
  if (!minRole(owner?.role, 'admin')) return

  return beginRefresh(ctx, server)
}
