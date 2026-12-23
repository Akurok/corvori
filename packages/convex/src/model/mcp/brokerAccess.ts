import type { McpServer } from '@cv/core/types/mcp'

import type { Id } from '../../_generated/dataModel'
import type { MutationCtx, QueryCtx } from '../../_generated/server'
import { error } from '../../errors'
import type { McpBrokerOutputArgs, McpBrokerQualifiedToolArgs, McpBrokerSearchArgs, McpBrokerServerArgs, McpBrokerTargetArgs } from '../../validators/mcpBroker'
import type { StreamExecutionArgs } from '../../validators/streams'
import { assignName, bindToolAlias, findName } from './brokerNames'
import { activeRuntimesFromRows, available, catalogStartupFailures, listSessionRuntimes, search as searchCatalog, startupFailuresFromRows, target as catalogTarget } from './catalogs/access'
import { outputAccess, requireExecution } from './operations/access'

/** Reads named servers and active runtimes without writing when all names exist. */
export async function contextState(ctx: QueryCtx, args: StreamExecutionArgs) {
  const { stream, servers, workspaceKey } = await available(ctx, args)
  const [runtimeRows, nameRows] = await Promise.all([
    listSessionRuntimes(ctx, stream.sessionId, stream.agentId),
    servers.length
      ? ctx.db
        .query('mcpBrokerNames')
        .withIndex('by_target',
          (q) => q.eq('sessionId', stream.sessionId).eq('kind', 'server'))
        .filter((q) => q.neq(q.field('alias'), true))
        .collect()
      : [],
  ])

  const runtimes = activeRuntimesFromRows(runtimeRows, servers)
  const boundNames = new Map(nameRows.map((row) => [row.target, row.name]))
  const allNamed = servers.every((server) => boundNames.has(server.recordId!))
  if (!allNamed) {
    return { needsAssign: true as const, servers: null, runtimes }
  }

  const startupFailures = startupFailuresFromRows(
    runtimeRows,
    workspaceKey,
    servers,
  )
  return {
    needsAssign: false as const,
    servers: servers.map((server) => ({
      ...server,
      name: boundNames.get(server.recordId!)!,
      startupError: startupFailures.get(server.id),
    })),
    runtimes,
  }
}

/** Registers server names without launching their processes. */
export async function servers(ctx: MutationCtx, args: StreamExecutionArgs) {
  const { stream, servers, workspaceKey } = await available(ctx, args)
  const startupFailures = await catalogStartupFailures(
    ctx,
    { sessionId: stream.sessionId, agentId: stream.agentId, workspaceKey },
    servers,
  )

  const named = []
  for (const server of servers) {
    const name = await assignName(
      ctx,
      stream.sessionId,
      'server',
      server.recordId!,
      serverBaseName(server),
    )
    named.push({
      ...server,
      name,
      startupError: startupFailures.get(server.id),
    })
  }

  return named
}

export async function server(ctx: QueryCtx, args: McpBrokerServerArgs) {
  const { stream, servers } = await available(ctx, args)
  const selected = await boundServer(ctx, stream.sessionId, servers, args.server)
  return selected ?? unknownServer(args.server)
}

/** Reserves an unambiguous server name before discovering its tools. */
export async function selectServer(
  ctx: MutationCtx,
  args: McpBrokerServerArgs,
) {
  const { stream, servers } = await available(ctx, args)
  const selected = await boundServer(ctx, stream.sessionId, servers, args.server)
  if (selected) return { recordId: selected.recordId!, name: args.server }

  const matches = servers.filter((row) => serverBaseName(row) === args.server)
  if (matches.length > 1) {
    const name = JSON.stringify(args.server)
    error(
      `Ambiguous MCP server name ${name}. `
        + 'Use search_mcp_tools({}) and choose the name for the intended server label.',
      409,
    )
  }
  const match = matches[0] ?? unknownServer(args.server)
  const recordId = match.recordId!
  const name = await assignName(
    ctx,
    stream.sessionId,
    'server',
    recordId,
    args.server,
  )
  return { recordId, name }
}

async function boundServer(
  ctx: QueryCtx,
  sessionId: Id<'sessions'>,
  servers: McpServer[],
  name: string,
) {
  const binding = await findName(ctx, sessionId, 'server', name)
  if (!binding) return undefined
  return servers.find((row) => row.recordId === binding.target)
    ?? unknownServer(name)
}

function unknownServer(name: string): never {
  error(
    `Unknown or unavailable MCP server name ${JSON.stringify(name)}. `
      + 'Use search_mcp_tools({}) and copy an available server name.',
    404,
  )
}

function serverBaseName(server: Pick<McpServer, 'componentName' | 'label'>) {
  return server.componentName ?? (server.label || 'MCP server')
}

/** Resolves a callable name and applies every existing catalog and live-access guard. */
export async function target(ctx: QueryCtx, args: McpBrokerTargetArgs) {
  const stream = await requireExecution(ctx, args)

  const binding = await findName(ctx, stream.sessionId, 'tool', args.tool)
  if (!binding) return null

  const tool = await ctx.db.get(binding.target as Id<'mcpCatalogTools'>)
  if (!tool) error('MCP tool name is stale; search again', 409)

  return catalogTarget(ctx, {
    ...args,
    serverId: tool.serverId,
    toolId: tool._id,
  })
}

/** Binds an exact native name to the current authorized catalog entry. */
export async function bindQualifiedTool(
  ctx: MutationCtx,
  args: McpBrokerQualifiedToolArgs,
) {
  const { stream, servers } = await available(ctx, args)
  const server = servers.find((row) => row.recordId === args.serverId)
  if (!server) error('MCP server unavailable', 404)

  const stored = await ctx.db.get(args.serverId)
  const catalogId = stored?.catalogId
  if (!catalogId || catalogId !== server.catalogId) {
    error(
      'MCP catalog is unavailable. Try searching this server for its tools.',
      409,
    )
  }
  const tool = await ctx.db
    .query('mcpCatalogTools')
    .withIndex('by_catalogId_name',
      (q) => q.eq('catalogId', catalogId).eq('name', args.nativeName))
    .unique()
  if (!tool) {
    error(
      `Unknown MCP tool name ${JSON.stringify(args.tool)}. `
        + 'Use search_mcp_tools with the server name to list its tools.',
      404,
    )
  }
  const resolved = await catalogTarget(ctx, { ...args, toolId: tool._id })
  await bindToolAlias(ctx, stream.sessionId, tool._id, args.tool)
  return resolved
}

/** Assigns names only to the bounded page actually exposed by discovery. */
export async function search(ctx: MutationCtx, args: McpBrokerSearchArgs) {
  const { stream, servers } = await available(ctx, args)
  const selected = args.server
    ? await boundServer(ctx, stream.sessionId, servers, args.server)
    : undefined
  if (args.server && !selected) unknownServer(args.server)
  const page = await searchCatalog(ctx, {
    ...args,
    serverId: selected?.recordId as Id<'mcpServers'> | undefined,
  })
  return 'servers' in page
    ? serverPage(ctx, stream.sessionId, page)
    : toolPage(ctx, stream.sessionId, args.server!, page)
}

type CatalogPage = Awaited<ReturnType<typeof searchCatalog>>
type ServerPage = Extract<CatalogPage, { servers: unknown }>
type ToolPage = Exclude<CatalogPage, ServerPage>

async function serverPage(
  ctx: MutationCtx,
  sessionId: Id<'sessions'>,
  page: ServerPage,
) {
  const servers = []
  for (const row of page.servers) {
    const name = await assignName(
      ctx,
      sessionId,
      'server',
      row.serverId!,
      serverBaseName(row),
    )
    servers.push({
      name,
      label: row.label,
      count: row.count,
      catalogRevision: row.catalogRevision,
      diagnostic: row.diagnostic,
    })
  }
  return { servers, nextCursor: page.nextCursor }
}

async function toolPage(
  ctx: MutationCtx,
  sessionId: Id<'sessions'>,
  server: string,
  page: ToolPage,
) {
  const tools = []
  for (const row of page.tools ?? []) {
    const name = await assignName(ctx, sessionId, 'tool', row.toolId, row.name)
    tools.push({
      name,
      originalName: row.name,
      server,
      description: row.description,
      descriptionTruncated: row.descriptionTruncated,
      diagnostic: row.diagnostic,
      definitionBytes: row.definitionBytes,
    })
  }
  return {
    tools,
    catalogRevision: 'catalogRevision' in page ? page.catalogRevision : undefined,
    total: 'total' in page ? page.total : undefined,
    diagnostic: 'diagnostic' in page ? page.diagnostic : undefined,
    nextCursor: page.nextCursor,
  }
}

export async function output(ctx: QueryCtx, args: McpBrokerOutputArgs) {
  const stream = await requireExecution(ctx, args)

  const binding = await findName(ctx, stream.sessionId, 'output', args.output)
  if (!binding) {
    error(
      'MCP output unavailable; use the output name returned by the call',
      404,
    )
  }

  return outputAccess(ctx, {
    ...args,
    operationId: binding.target as Id<'mcpOperations'>,
  })
}
