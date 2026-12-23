import type { Doc } from '@cv/convex/_generated/dataModel'
import type { QueryCtx } from '@cv/convex/_generated/server'
import { error } from '@cv/convex/errors'
import { minRole } from '@cv/convex/lib/roles'
import type { McpCatalogDefinitionAccessArgs, McpCatalogSearchArgs, McpCatalogTargetArgs } from '@cv/convex/validators/mcpCatalogs'
import type { StreamExecutionArgs } from '@cv/convex/validators/streams'
import { sha256 } from '@cv/core/sha256'
import { type McpServer, mcpToolName } from '@cv/core/types'

import { getSessionWithWorkspace, workspaceKey } from '../../session/folderContext'
import { requireExecution } from '../operations/access'
import { hasInvocationAccess, runtimeScope } from '../runtime'
import { resolve } from '../servers'
import { canReadMcpTool, isMcpServerSelected, isMcpToolSelected } from '../toolPolicy'

/** Catalog visibility follows the same live agent and local-process authority as execution. */
async function catalogActor(ctx: QueryCtx, execution: StreamExecutionArgs) {
  const stream = await requireExecution(ctx, execution)
  const agent = await ctx.db.get(stream.agentId)
  const invoker = await ctx.db.get(stream.invokedBy)
  const session = await getSessionWithWorkspace(ctx, stream.sessionId)

  if (!agent || !invoker || !session) {
    error('MCP catalog access revoked', 403)
  }
  if (session.settings?.disabled || session.contextLock) {
    error('MCP catalog access revoked', 403)
  }
  if (!(await hasInvocationAccess(ctx, session._id, invoker._id))) {
    error('MCP catalog access revoked', 403)
  }

  return { stream, agent, invoker, workspaceKey: workspaceKey(session.workspace) }
}

export async function available(ctx: QueryCtx, execution: StreamExecutionArgs) {
  const { stream, agent, invoker, workspaceKey } = await catalogActor(
    ctx,
    execution,
  )

  const servers = (
    await resolve(ctx, agent.ownerId, {
      agentId: agent._id,
      sessionId: stream.sessionId,
    })
  ).filter((server) => {
    if (!server.enabled) return false
    if (server.transport === 'stdio' && !minRole(invoker.role, 'admin')) {
      return false
    }
    return isMcpServerSelected(agent, server)
  })

  return { stream, agent, servers, workspaceKey }
}

/** Rejects handles from other owners, servers, revisions or unselected targets. */
export async function target(ctx: QueryCtx, args: McpCatalogTargetArgs) {
  const { agent, servers } = await available(ctx, args)
  const stored = await ctx.db.get(args.serverId)
  const server = servers.find((server) => server.id === stored?.key)
  const tool = await ctx.db.get(args.toolId)

  if (!server) {
    error('MCP target unavailable', 404)
  }
  if (!tool || tool.serverId !== args.serverId) {
    error('MCP target unavailable', 404)
  }
  if (stored?.ownerId !== agent.ownerId) {
    error('MCP target unavailable', 404)
  }
  if (tool.catalogId !== server.catalogId) {
    error('MCP catalog target is stale; search again', 409)
  }

  const selected = server.tools?.find((meta) => meta.name === tool.name)
  if (!selected) {
    error('MCP target is restricted', 403)
  }

  const selectedTarget = args.forDefinition
    ? canReadMcpTool(agent, server, selected)
    : isMcpToolSelected(agent, server, selected)
  if (!selectedTarget) {
    error('MCP target is restricted', 403)
  }

  const catalog = await ctx.db.get(tool.catalogId)
  if (catalog?.configRevision !== (stored?.revision ?? 0)) {
    error('MCP configuration changed; refresh the catalog', 409)
  }
  if (!catalog?.fingerprint) {
    error('MCP catalog revision unavailable; refresh the catalog', 409)
  }

  return { server, tool, selected, catalogRevision: catalog.fingerprint }
}

/** Lists servers first, then searches a selected server's bounded catalog page. */
export async function search(ctx: QueryCtx, args: McpCatalogSearchArgs) {
  const { stream, agent, servers, workspaceKey } = await available(ctx, args)
  const runtime = {
    sessionId: stream.sessionId,
    agentId: stream.agentId,
    workspaceKey,
  }
  const limit = Math.max(1, Math.min(25, args.limit))
  if (args.query.length > 200) error('MCP search query is too long', 400)

  if (!args.serverId) return listServers(ctx, runtime, servers, args, limit)
  const stored = await ctx.db.get(args.serverId)
  const server = servers.find((server) => server.id === stored?.key)
  if (!server || stored?.ownerId !== agent.ownerId) {
    error('MCP server unavailable', 404)
  }

  if (!server.catalogId) {
    const failures = await catalogStartupFailures(ctx, runtime, [server])
    return {
      tools: [],
      diagnostic: catalogDiagnostic(server, failures.get(server.id)),
      nextCursor: null,
    }
  }

  const catalog = await ctx.db.get(
    server.catalogId as Doc<'mcpCatalogs'>['_id'],
  )
  if (catalog?.configRevision !== (stored.revision ?? 0)) {
    error('MCP configuration changed; refresh the catalog', 409)
  }

  const fingerprint = await sha256(
    JSON.stringify([
      server.catalogId,
      args.query,
      agent.tools,
      server.tools?.map((tool) => [
        tool.name,
        tool.enabled,
        tool.nameOverride,
        tool.allowInReadOnly,
      ]),
    ]),
  )

  const offset = cursorOffset(args.cursor, fingerprint)

  const rows = await ctx.db
    .query('mcpCatalogTools')
    .withIndex('by_catalogId_order', (q) => q.eq('catalogId', stored.catalogId!))
    .collect()

  const policies = new Map(server.tools?.map((tool) => [tool.name, tool]))
  const needle = args.query.toLocaleLowerCase()

  const matches = rows.filter((row) => {
    const policy = policies.get(row.name)
    if (!policy) return false
    const selected = canReadMcpTool(agent, server, policy)
    const text = `${row.name} ${policy.nameOverride ?? ''} ${row.description ?? ''}`
      .toLocaleLowerCase()
    return selected && text.includes(needle)
  })
  const exactIndex = matches.findIndex((row) => row.name === args.query)
  if (exactIndex > 0) matches.unshift(...matches.splice(exactIndex, 1))

  return {
    catalogId: server.catalogId,
    catalogRevision: catalog?.fingerprint,
    total: matches.length,
    tools: matches.slice(offset, offset + limit).map((row) => ({
      toolId: row._id,
      serverId: args.serverId,
      name: row.name,
      alias: mcpToolName(server, policies.get(row.name)!),
      description: row.description,
      descriptionTruncated: row.descriptionTruncated,
      diagnostic: row.diagnostic,
      definitionBytes: row.bytes,
    })),
    nextCursor: nextCursor(offset, limit, matches.length, fingerprint),
  }
}

async function listServers(
  ctx: QueryCtx,
  runtime: CatalogRuntimeScope,
  servers: McpServer[],
  args: McpCatalogSearchArgs,
  limit: number,
) {
  const fingerprint = await sha256(
    JSON.stringify(
      servers.map((server) => [server.id, server.catalogId, server.revision]),
    ) + args.query,
  )
  const offset = cursorOffset(args.cursor, fingerprint)
  const matching = servers.filter((server) =>
    server.label.toLowerCase().includes(args.query.toLowerCase())
  )
  const currentPage = matching.slice(offset, offset + limit)
  const failures = await catalogStartupFailures(ctx, runtime, currentPage)
  const page = []

  for (const server of currentPage) {
    const catalog = server.catalogId
      ? await ctx.db.get(server.catalogId as Doc<'mcpCatalogs'>['_id'])
      : null
    page.push({
      serverId: server.recordId,
      label: server.label,
      componentName: server.componentName,
      count: catalog?.count,
      catalogId: server.catalogId,
      catalogRevision: catalog?.fingerprint,
      diagnostic: catalogDiagnostic(server, failures.get(server.id)),
    })
  }

  return {
    servers: page,
    nextCursor: nextCursor(offset, limit, matching.length, fingerprint),
  }
}

type CatalogRuntimeScope = Pick<Doc<'streams'>, 'sessionId' | 'agentId'> & {
  workspaceKey: string
}

/** Reads startup failures for the current agent, session, and configuration. */
export async function catalogStartupFailures(
  ctx: QueryCtx,
  runtime: CatalogRuntimeScope,
  servers: McpServer[],
) {
  if (!servers.length) return new Map<string, string>()
  const rows = await listSessionRuntimes(ctx, runtime.sessionId, runtime.agentId)
  return startupFailuresFromRows(rows, runtime.workspaceKey, servers)
}

/** Reads all MCP runtime rows scoped to a session and agent. */
export function listSessionRuntimes(
  ctx: QueryCtx,
  sessionId: Doc<'streams'>['sessionId'],
  agentId: Doc<'streams'>['agentId'],
) {
  return ctx.db
    .query('mcpRuntimes')
    .withIndex('by_sessionId_agentId_serverKey',
      (q) => q.eq('sessionId', sessionId).eq('agentId', agentId))
    .collect()
}

/** Extracts current-revision startup failures from preloaded session runtimes. */
export function startupFailuresFromRows(
  rows: readonly Doc<'mcpRuntimes'>[],
  workspaceKey: string,
  servers: readonly McpServer[],
) {
  const failures = new Map<string, string>()
  if (!servers.length) return failures

  const revisions = new Map(
    servers.map((server) => [server.id, String(server.revision ?? 0)]),
  )
  for (const row of rows) {
    if (row.state !== 'lost' || row.bootId) continue
    if (row.workspaceKey !== workspaceKey) continue
    if (revisions.get(row.serverKey) !== row.revision) continue
    const reason = row.reason?.slice(0, 512) ?? 'MCP connection lost'
    failures.set(row.serverKey, reason)
  }

  return failures
}

/** Extracts connected runtimes matching available servers from preloaded rows. */
export function activeRuntimesFromRows(
  rows: readonly Doc<'mcpRuntimes'>[],
  servers: readonly McpServer[],
) {
  const serverIds = new Map(
    servers.map((server) => [server.id, server.recordId]),
  )
  return rows
    .filter((row) => row.state === 'connected' && serverIds.has(row.serverKey))
    .map((row) => ({
      scope: runtimeScope(row),
      initialization: row.initialization,
      bootId: row.bootId,
      generation: row.generation,
      serverId: serverIds.get(row.serverKey),
    }))
}

function catalogDiagnostic(server: McpServer, startupError?: string) {
  const settings = server.toolkitId ? 'Toolkits settings' : 'MCP settings'
  if (startupError) {
    return `Startup failed. ${startupError} Check the server in ${settings}, then try a new call.`
  }
  if (server.catalogError) return server.catalogError
  if (server.catalogId) return undefined
  return server.toolkitId
    ? 'Catalog not yet discovered. Search this server or call a known tool as server.tool.'
    : 'Catalog not yet discovered. Refresh the catalog in MCP settings.'
}

function cursorOffset(cursor: string | undefined, fingerprint: string) {
  if (!cursor) return 0
  try {
    const parsed = JSON.parse(cursor)
    if (parsed.fingerprint !== fingerprint) throw new Error('stale')
    const offsetInRange = Number.isSafeInteger(parsed.offset) && parsed.offset >= 0
    if (!offsetInRange) throw new Error('invalid offset')
    return parsed.offset as number
  } catch {
    error('MCP search cursor is stale or invalid; search again', 409)
  }
}

function nextCursor(
  offset: number,
  limit: number,
  count: number,
  fingerprint: string,
) {
  return offset + limit < count
    ? JSON.stringify({ offset: offset + limit, fingerprint })
    : null
}

/** Frozen references remain readable only by the owner of their published catalog. */
export async function definitionAccess(
  ctx: QueryCtx,
  args: McpCatalogDefinitionAccessArgs,
) {
  const { agent } = await catalogActor(ctx, args)
  const tool = await ctx.db
    .query('mcpCatalogTools')
    .withIndex('by_definitionRef', (q) => q.eq('definitionRef', args.definitionRef))
    .unique()

  const catalog = tool ? await ctx.db.get(tool.catalogId) : null
  if (!catalog) {
    error('MCP definition access denied', 403)
  }
  if (catalog.ownerId !== agent.ownerId) {
    error('MCP definition access denied', 403)
  }
  if (catalog.state !== 'ready') {
    error('MCP definition access denied', 403)
  }

  return true
}
