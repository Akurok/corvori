import { limitError } from '@cv/core/limit-errors'
import { MAX_MCP_SERVERS } from '@cv/core/limits'
import type { McpServer, McpToolMeta } from '@cv/core/types'
import { mcpConnectionSchema, mcpToolName, validateMcpTools } from '@cv/core/types'
import { mcpServerSelection } from '@cv/core/types/mcp-catalog'
import { toolkitWorkspaceSettings } from '@cv/core/types/toolkit'

import { internal } from '../../_generated/api'
import type { Doc, Id } from '../../_generated/dataModel'
import type { MutationCtx, QueryCtx } from '../../_generated/server'
import { error } from '../../errors'
import type { AuthMutationCtx, AuthQueryCtx } from '../../functions'
import { minRole } from '../../lib/roles'
import { sharedSessionId } from '../../lib/subagent'
import type { McpExecutionArgs, McpServerInput } from '../../validators/mcp'
import * as Credentials from '../credentials'
import { getSessionWithWorkspace } from '../session/folderContext'
import { getMode } from '../session/sessions'
import { ownsExecution } from '../stream/execution'
import { availableToolkits } from '../toolkits/access'
import { catalogRows } from './catalogs/records'
import { launchFields, parseSecrets, saveCredentials } from './configuration'
import { assertUniqueServerNames, duplicateMcpNames } from './nameConflicts'
import { revokeRestrictedTargets } from './policyRevocation'
import { authorizeRuntime, revoke } from './runtime'
import { isMcpServerSelected, isMcpToolSelected } from './toolPolicy'

/** Resolves live server configuration and mode immediately before execution. */
export async function _getExecution(
  ctx: MutationCtx,
  {
    agentId,
    sessionId,
    serverKey,
    toolName,
    streamId,
    generation,
  }: McpExecutionArgs,
) {
  if (!streamId || generation === undefined) return null

  const [agent, session, stream] = await Promise.all([
    ctx.db.get(agentId),
    ctx.db.get(sessionId),
    ctx.db.get(streamId),
  ])
  if (!agent || !session || !stream) return null
  if (!ownsExecution(stream, { streamId, generation })) return null
  if (stream.sessionId !== sessionId || stream.agentId !== agentId) return null

  const [invoker, serverRow] = await Promise.all([
    ctx.db.get(stream.invokedBy),
    findServerByKey(ctx, agent.ownerId, serverKey),
  ])
  if (!invoker || !serverRow || !serverRow.enabled) return null

  const localExecutionForbidden = serverRow.transport === 'stdio'
    && !minRole(invoker.role, 'admin')
  if (localExecutionForbidden) return null

  const server = await resolveServerByKey(ctx, serverRow, {
    agent,
    sessionId,
    withCredentials: true,
  })
  if (!server || !server.enabled) return null

  const selectedTool = server.tools?.some(
    (meta) =>
      (!toolName || meta.name === toolName)
      && isMcpToolSelected(agent, server, meta),
  )
  if (toolName ? !selectedTool : !isMcpServerSelected(agent, server)) {
    return null
  }

  const [runtime, mode] = await Promise.all([
    authorizeRuntime(ctx, {
      ownerId: agent.ownerId,
      sessionId,
      agentId,
      invokedBy: invoker._id,
      serverKey,
      revision: server.revision ?? 0,
    }),
    getMode(ctx, sharedSessionId(session)),
  ])

  return {
    server,
    readOnly: mode === 'plan',
    runtime,
  }
}

/** Resolves a single MCP server by key without loading sibling servers or credentials unless requested. */
export async function resolveByKey(
  ctx: QueryCtx | MutationCtx,
  ownerId: Id<'users'>,
  serverKey: string,
  options: {
    agent: Doc<'agents'>
    sessionId: Id<'sessions'>
    withCredentials?: boolean
  },
): Promise<McpServer | null> {
  const serverRow = await findServerByKey(ctx, ownerId, serverKey)
  if (!serverRow) return null
  return resolveServerByKey(ctx, serverRow, options)
}

async function resolveServerByKey(
  ctx: QueryCtx | MutationCtx,
  server: Doc<'mcpServers'>,
  options: {
    agent: Doc<'agents'>
    sessionId: Id<'sessions'>
    withCredentials?: boolean
  },
): Promise<McpServer | null> {
  const { agent, sessionId, withCredentials = false } = options
  let launch = launchFields(server)
  let enabled = server.enabled

  if (server.toolkitId) {
    const [active, sessionWithWorkspace] = await Promise.all([
      availableToolkits(ctx, agent._id, sessionId),
      getSessionWithWorkspace(ctx, sessionId),
    ])
    enabled &&= active.some((row) => row._id === server.toolkitId)
    if (!enabled) return null
    try {
      launch = toolkitWorkspaceSettings(
        launch,
        sessionWithWorkspace?.workspace?.path,
      )
    } catch {
      return null
    }
  }

  const [catalogId, tools, apiKey, rawSecrets] = await Promise.all([
    currentCatalogId(ctx, server),
    resolvedTools(ctx, server),
    withCredentials
      ? Credentials.get(ctx, server.ownerId, 'mcp', server.key)
      : undefined,
    withCredentials
      ? Credentials.get(ctx, server.ownerId, 'mcp-env', server.key)
      : undefined,
  ])

  let resolved: McpServer = {
    toolkitId: server.toolkitId,
    componentName: server.componentName,
    recordId: server._id,
    id: server.key,
    label: server.label,
    ...launch,
    transport: server.transport,
    enabled,
    catalogId,
    catalogCount: catalogId ? server.catalogCount : undefined,
    catalogError: server.catalogError,
    brokerEnabled: server.brokerEnabled,
    apiKey,
    secretEnv: parseSecrets(rawSecrets),
    revision: server.revision,
    tools,
  }

  const brokerSelected = resolved.brokerEnabled === true
    && agent.tools?.includes(mcpServerSelection(resolved))
  if (!server.toolkitId && !brokerSelected) {
    resolved = await markDirectNameClashes(ctx, server.ownerId, resolved)
  }
  return resolved
}

async function markDirectNameClashes(
  ctx: QueryCtx | MutationCtx,
  ownerId: Id<'users'>,
  target: McpServer,
): Promise<McpServer> {
  const siblings = (await listServers(ctx, ownerId)).filter(
    (row) => !row.toolkitId && row._id !== target.recordId,
  )
  const siblingNames = await Promise.all(
    siblings.map(async (row) => ({
      label: row.label,
      tools: await resolvedTools(ctx, row),
    })),
  )
  const duplicates = duplicateMcpNames([
    { label: target.label, tools: target.tools },
    ...siblingNames,
  ])
  if (!duplicates.size) return target

  return {
    ...target,
    tools: (target.tools ?? []).map((tool) => ({
      ...tool,
      ...(duplicates.has(mcpToolName(target, tool)) && { nameClash: true }),
    })),
  }
}

/** What the settings UI renders. */
export type McpServerView = Omit<McpServer, 'apiKey' | 'secretEnv'> & {
  secretEnvNames: string[]
  _id: Id<'mcpServers'>
  hasKey: boolean
}

export async function list(ctx: AuthQueryCtx): Promise<McpServerView[]> {
  const servers = (await listServers(ctx, ctx.userId)).filter(
    (server) => !server.toolkitId,
  )
  const keys = await Credentials.map(ctx, ctx.userId, 'mcp')
  const secrets = await Credentials.map(ctx, ctx.userId, 'mcp-env')

  return Promise.all(
    servers.map(async (server) => ({
      _id: server._id,
      id: server.key,
      label: server.label,
      ...launchFields(server),
      transport: server.transport,
      enabled: server.enabled,
      catalogId: server.catalogId,
      catalogCount: server.catalogCount,
      catalogError: server.catalogError,
      brokerEnabled: server.brokerEnabled,
      tools: await listTools(ctx, server._id),
      hasKey: keys.has(server.key),
      secretEnvNames: Object.keys(parseSecrets(secrets.get(server.key))),
    })),
  )
}

type McpResolveOptions = {
  withCredentials?: boolean
  agentId?: Id<'agents'>
  sessionId?: Id<'sessions'>
}

/**
 * Servers joined with their tools. Only pass `withCredentials` if used
 * internally, never send them to the client.
 */
export async function resolve(
  ctx: QueryCtx | MutationCtx,
  ownerId: Id<'users'>,
  { withCredentials = false, agentId, sessionId }: McpResolveOptions = {},
): Promise<McpServer[]> {
  const servers = await listServers(ctx, ownerId)
  const active = agentId ? await availableToolkits(ctx, agentId, sessionId) : []
  const enabledIds = new Set(active.map((row) => row._id))
  const session = sessionId
    ? await getSessionWithWorkspace(ctx, sessionId)
    : null

  const keys = withCredentials
    ? await Credentials.map(ctx, ownerId, 'mcp')
    : new Map<string, string>()

  const secrets = withCredentials
    ? await Credentials.map(ctx, ownerId, 'mcp-env')
    : new Map<string, string>()

  const resolved = await Promise.all(
    servers.map(async (server) => {
      let launch = launchFields(server)
      let enabled = server.enabled
      if (server.toolkitId) {
        enabled &&= enabledIds.has(server.toolkitId)
        try {
          launch = toolkitWorkspaceSettings(launch, session?.workspace?.path)
        } catch {
          enabled = false
        }
      }
      const catalogId = await currentCatalogId(ctx, server)
      return {
        toolkitId: server.toolkitId,
        componentName: server.componentName,
        recordId: server._id,
        id: server.key,
        label: server.label,
        ...launch,
        transport: server.transport,
        enabled,
        catalogId,
        catalogCount: catalogId ? server.catalogCount : undefined,
        catalogError: server.catalogError,
        brokerEnabled: server.brokerEnabled,
        apiKey: keys.get(server.key),
        secretEnv: parseSecrets(secrets.get(server.key)),
        revision: server.revision,
        tools: await resolvedTools(ctx, server),
      }
    }),
  )
  // dprint-ignore
  const duplicates = duplicateMcpNames(resolved.filter(server => !server.toolkitId))
  if (!duplicates.size) return resolved

  return resolved.map(server => ({
    ...server,
    tools: server.tools.map(tool => ({
      ...tool,
      ...(!server.toolkitId && duplicates.has(mcpToolName(server, tool))
        && { nameClash: true }),
    })),
  }))
}

/**
 * Replaces the whole server list from the settings form. Already discovered
 * ones keep their tools.
 */
export async function replaceAll(
  ctx: AuthMutationCtx,
  { servers }: { servers: McpServerInput[] },
) {
  if (servers.length > MAX_MCP_SERVERS) {
    error(limitError('mcpServers'), 400)
  }

  const stored = await listServers(ctx, ctx.userId)
  const toolkitKeys = new Set(
    stored.filter((row) => row.toolkitId).map((row) => row.key),
  )
  if (servers.length + toolkitKeys.size > MAX_MCP_SERVERS) {
    error(limitError('mcpServers'), 400)
  }

  const existing = stored.filter((server) => !server.toolkitId)
  const byKey = new Map(existing.map((server) => [server.key, server]))
  await assertUniqueServerNames(ctx, servers, byKey)
  const seen = new Set<string>()

  for (const [order, input] of servers.entries()) {
    if (toolkitKeys.has(input.key)) {
      error('Toolkit servers use Toolkits settings', 400)
    }
    if (seen.has(input.key)) continue
    seen.add(input.key)
    await saveServer(ctx, input, byKey.get(input.key), order)
  }

  for (const server of existing) {
    if (seen.has(server.key)) continue
    await removeServer(ctx, server)
  }
}

async function saveServer(
  ctx: AuthMutationCtx,
  input: McpServerInput,
  server: Doc<'mcpServers'> | undefined,
  order: number,
) {
  const { apiKey, secretEnv, tools, ...fields } = input
  const parsed = mcpConnectionSchema.safeParse({ ...fields, secretEnv })
  if (!parsed.success) {
    error(parsed.error.issues[0]?.message ?? 'Invalid MCP connection', 400)
  }

  const localChange = fields.transport === 'stdio'
    || server?.transport === 'stdio' // prettier-ignore
  const changed = connectionChanged(server, input)
  const toolsChanged = tools !== undefined
    && server
    && !sameTools(await toolRows(ctx, server._id), validateMcpTools(tools))
  const localConfigurationChanged = localChange && (changed || toolsChanged)
  if (localConfigurationChanged && !minRole(ctx.role, 'admin')) {
    error('Local MCP configuration requires admin access', 403)
  }
  if (server && changed) {
    await revoke(
      ctx,
      { ownerId: ctx.userId, serverKey: server.key },
      'MCP configuration changed',
    )
  }

  const revision = (server?.revision ?? 0) + (changed ? 1 : 0)
  let serverId: Id<'mcpServers'>
  if (server) {
    serverId = server._id
    await ctx.db.patch(serverId, {
      ...fields,
      ...launchFields(fields),
      revision,
      order,
    })
  } else {
    serverId = await ctx.db.insert('mcpServers', {
      ownerId: ctx.userId,
      ...fields,
      revision,
      order,
    })
  }

  await saveCredentials(ctx, fields.key, apiKey, secretEnv)
  if (tools) await writeTools(ctx, serverId, tools)
  if (
    server
    && (toolsChanged || server.brokerEnabled !== fields.brokerEnabled)
  ) await revokeRestrictedTargets(ctx, ctx.userId, server.key)
}

/** Compares connection authority separately from presentation-only tool metadata. */
function connectionChanged(
  server: Doc<'mcpServers'> | undefined,
  input: McpServerInput,
): boolean {
  if (!server) return true
  const previous = { transport: server.transport, ...launchFields(server) }
  const next = { transport: input.transport, ...launchFields(input) }
  return (
    JSON.stringify(previous) !== JSON.stringify(next)
    || server.enabled !== input.enabled
    || server.label !== input.label
    || input.apiKey !== undefined
    || input.secretEnv !== undefined
  )
}

export async function removeServer(
  ctx: AuthMutationCtx,
  server: Doc<'mcpServers'>,
) {
  if (server.transport === 'stdio' && !minRole(ctx.role, 'admin')) {
    error('Local MCP configuration requires admin access', 403)
  }
  await revoke(
    ctx,
    { ownerId: ctx.userId, serverKey: server.key },
    'MCP server removed',
  )
  await Credentials.remove(ctx, ctx.userId, 'mcp-env', server.key)
  for (const tool of await toolRows(ctx, server._id)) {
    await ctx.db.delete(tool._id)
  }
  await Credentials.remove(ctx, ctx.userId, 'mcp', server.key)
  if (server.catalogId) {
    await ctx.scheduler.runAfter(0, internal.actions.mcpCatalogs._expire, {
      catalogId: server.catalogId,
    })
  }
  await ctx.db.delete(server._id)
}

/** Replaces a server's tool set. */
export async function writeTools(
  ctx: AuthMutationCtx,
  serverId: Id<'mcpServers'>,
  tools: McpToolMeta[],
) {
  const next = validateMcpTools(tools).map(
    ({ definitionRef: _, ...tool }) => tool,
  )
  const existing = await toolRows(ctx, serverId)
  if (sameTools(existing, next)) return

  for (const row of existing) await ctx.db.delete(row._id)
  for (const [order, tool] of next.entries()) {
    await ctx.db.insert('mcpTools', { serverId, ...tool, order })
  }
}

function sameTools(existing: Doc<'mcpTools'>[], next: McpToolMeta[]): boolean {
  return (
    existing.length === next.length
    && existing.every(
      (row, index) =>
        row.name === next[index].name
        && row.allowInReadOnly === next[index].allowInReadOnly
        && row.nameOverride === next[index].nameOverride
        && row.description === next[index].description
        && row.descriptionOverride === next[index].descriptionOverride
        && row.inputSchema === next[index].inputSchema
        && row.enabled === next[index].enabled
        && row.diagnostic === next[index].diagnostic
        && row.definitionRef === next[index].definitionRef,
    )
  )
}

/** The server row, for ownership check. */
export async function get(
  ctx: AuthQueryCtx,
  { serverId }: { serverId: Id<'mcpServers'> },
) {
  const server = await ctx.db.get(serverId)
  if (!server) error('Not found', 404)
  if (server.ownerId !== ctx.userId) error('Not found', 404)
  return { _id: server._id, url: server.url, transport: server.transport }
}

function findServerByKey(
  ctx: QueryCtx | MutationCtx,
  ownerId: Id<'users'>,
  key: string,
) {
  return ctx.db
    .query('mcpServers')
    .withIndex('by_ownerId_key', (q) => q.eq('ownerId', ownerId).eq('key', key))
    .unique()
}

function listServers(ctx: QueryCtx | MutationCtx, ownerId: Id<'users'>) {
  return ctx.db
    .query('mcpServers')
    .withIndex('by_ownerId_order', (q) => q.eq('ownerId', ownerId))
    .order('asc')
    .collect()
}

function toolRows(ctx: QueryCtx | MutationCtx, serverId: Id<'mcpServers'>) {
  return ctx.db
    .query('mcpTools')
    .withIndex('by_serverId_order', (q) => q.eq('serverId', serverId))
    .order('asc')
    .collect()
}

export async function listTools(
  ctx: QueryCtx | MutationCtx,
  serverId: Id<'mcpServers'>,
): Promise<McpToolMeta[]> {
  const rows = await toolRows(ctx, serverId)
  return rows.map(
    ({ _id: _, _creationTime: __, serverId: ___, order: ____, ...tool }) => tool,
  )
}

/** Keeps schemas out of reactive stream state while preserving exact definition references. */
async function resolvedTools(
  ctx: QueryCtx,
  server: Doc<'mcpServers'>,
): Promise<McpToolMeta[]> {
  const overrides = await listTools(ctx, server._id)
  if (!server.catalogId) return overrides

  const catalog = await ctx.db.get(server.catalogId)
  if (catalog?.configRevision !== (server.revision ?? 0)) return []

  const byName = new Map(overrides.map((tool) => [tool.name, tool]))

  return (await catalogRows(ctx, server)).map((row) => ({
    name: row.name,
    description: row.description,
    definitionRef: row.definitionRef,
    diagnostic: row.diagnostic,
    nameOverride: byName.get(row.name)?.nameOverride,
    descriptionOverride: byName.get(row.name)?.descriptionOverride,
    allowInReadOnly: byName.get(row.name)?.allowInReadOnly,
    enabled: byName.get(row.name)?.enabled,
  }))
}

export async function currentCatalogId(
  ctx: QueryCtx,
  server: Doc<'mcpServers'>,
) {
  if (!server.catalogId) return undefined
  const catalog = await ctx.db.get(server.catalogId)
  return catalog?.configRevision === (server.revision ?? 0)
    ? server.catalogId
    : undefined
}
