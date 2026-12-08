import { mcpToolName } from '@cv/core/types/mcp'

import type { Doc } from '../../_generated/dataModel'
import type { QueryCtx } from '../../_generated/server'
import { error } from '../../errors'
import type { McpServerInput } from '../../validators/mcp'

type CatalogToolName = { name: string; nameOverride?: string }
type ServerNames = { label: string; tools?: CatalogToolName[] }

function namedTools(server: ServerNames) {
  return (server.tools ?? []).map(tool => ({
    alias: mcpToolName(server, tool),
    description: `${server.label || 'Unlabeled server'} / ${tool.name}`,
  }))
}

export function duplicateMcpNames(servers: ServerNames[]) {
  const seen = new Set<string>()
  const duplicates = new Set<string>()
  for (const server of servers) {
    for (const { alias } of namedTools(server)) {
      if (seen.has(alias)) duplicates.add(alias)
      seen.add(alias)
    }
  }
  return duplicates
}

function assertUniqueNames(servers: ServerNames[]) {
  const seen = new Map<string, string>()
  for (const server of servers) {
    for (const { alias, description } of namedTools(server)) {
      const previous = seen.get(alias)
      if (previous !== undefined) {
        error(
          `Duplicate MCP tool name "${alias}" for "${previous}" and "${description}". Rename one of the tools or servers.`,
          409,
        )
      }
      seen.set(alias, description)
    }
  }
}

async function configuredNames(
  ctx: QueryCtx,
  server: Doc<'mcpServers'> | undefined,
  draft?: Pick<McpServerInput, 'label' | 'tools'>,
  catalogId = server?.catalogId,
): Promise<ServerNames> {
  const label = draft?.label ?? server?.label ?? ''
  const overrides = draft?.tools ?? (server
    ? await ctx.db.query('mcpTools')
      .withIndex('by_serverId_order', q => q.eq('serverId', server._id))
      .collect()
    : [])
  if (!catalogId) return { label, tools: overrides }

  const byName = new Map(overrides.map(tool => [tool.name, tool.nameOverride]))
  const rows = await ctx.db.query('mcpCatalogTools')
    .withIndex('by_catalogId_order', q => q.eq('catalogId', catalogId))
    .collect()
  return {
    label,
    tools: rows.map(({ name }) => ({ name, nameOverride: byName.get(name) })),
  }
}

export async function assertUniqueServerNames(
  ctx: QueryCtx,
  inputs: McpServerInput[],
  stored: Map<string, Doc<'mcpServers'>>,
) {
  const servers = await Promise.all(
    inputs.map(input => configuredNames(ctx, stored.get(input.key), input)),
  )
  assertUniqueNames(servers)
}

export async function assertUniquePublishedNames(
  ctx: QueryCtx,
  catalog: Doc<'mcpCatalogs'>,
  servers: Doc<'mcpServers'>[],
) {
  const source = servers.find(server => server._id === catalog.serverId)
  if (!source || source.toolkitId) return
  const names = await Promise.all(
    servers.filter(server => !server.toolkitId).map(server => {
      const id = server._id === catalog.serverId
        ? catalog._id
        : server.catalogId
      return configuredNames(ctx, server, undefined, id)
    }),
  )
  assertUniqueNames(names)
}
