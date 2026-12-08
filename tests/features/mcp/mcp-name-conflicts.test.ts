import type { Id } from '@cv/convex/_generated/dataModel'
import * as Catalogs from '@cv/convex/model/mcp/catalogs/records'
import { replaceAll } from '@cv/convex/model/mcp/servers'
import { listTools } from '@cv/convex/model/tool/metas'
import { expect, test } from 'bun:test'
import { skillsDatabase } from '~/tests/helpers/skills-db'

const primary = {
  key: 'main',
  label: '',
  url: 'https://example.test/mcp',
  transport: 'http',
  enabled: true,
} as const

const disabledBroker = {
  ...primary,
  key: 'broker',
  enabled: false,
  brokerEnabled: true,
} as const

test('MCP save permits built-in aliases and rejects duplicates involving disabled tools and servers', async () => {
  const { ctx, rows } = skillsDatabase()
  const first = { name: 'fetch', nameOverride: 'web_fetch' }
  await replaceAll(ctx, { servers: [{ ...primary, tools: [first] }] })
  expect(await listTools(ctx)).toContainEqual(expect.objectContaining({
    name: 'web_fetch',
    category: 'mcp',
    selectionKey: expect.any(String),
  }))

  const second = { name: 'other', nameOverride: 'web fetch', enabled: false }
  await expect(replaceAll(ctx, {
    servers: [{ ...primary, tools: [first, second] }],
  })).rejects.toThrow(/Duplicate MCP tool name .*web_fetch/)
  await expect(replaceAll(ctx, {
    servers: [
      { ...primary, tools: [first] },
      { ...disabledBroker, tools: [second] },
    ],
  })).rejects.toThrow(/Duplicate MCP tool name .*web_fetch/)
  expect(rows('mcpServers')).toHaveLength(1)
  expect(rows('mcpTools').map(tool => tool.name)).toEqual(['fetch'])
})

test('MCP save and refresh check off-page catalog tools and preserve the published revision', async () => {
  const { ctx, db, rows } = skillsDatabase()
  const other = { ...disabledBroker, tools: [{ name: 'new_tool' }] }
  await replaceAll(ctx, { servers: [primary, other] })
  const server = rows('mcpServers').find(row => row.key === primary.key)!
  const serverId = server._id as Id<'mcpServers'>
  const previous = await Catalogs.begin(ctx, { serverId })
  await appendNames(ctx, previous,
    Array.from({ length: 22 }, (_, i) => `tool_${i}`))
  await Catalogs.publish(ctx, {
    catalogId: previous,
    count: 22,
    fingerprint: 'first',
  })

  await expect(replaceAll(ctx, {
    servers: [{
      ...primary,
      tools: [{ name: 'tool_0', nameOverride: 'tool_21' }],
    }, other],
  })).rejects.toThrow(/Duplicate MCP tool name .*tool_21/)

  await expect(replaceAll(ctx, {
    servers: [primary, {
      ...other,
      tools: [{ name: 'new_tool', nameOverride: 'tool_21' }],
    }],
  })).rejects.toThrow(/Duplicate MCP tool name .*tool_21/)

  const proposed = await Catalogs.begin(ctx, { serverId })
  await appendNames(ctx, proposed, ['new_tool'])
  await expect(Catalogs.publish(ctx, {
    catalogId: proposed,
    count: 1,
    fingerprint: 'second',
  })).rejects.toThrow(/Duplicate MCP tool name .*new_tool/)
  expect((await db.get(serverId))?.catalogId).toBe(previous)
  expect(rows('mcpTools')[0]?.nameOverride).toBeUndefined()
})

function appendNames(
  ctx: Parameters<typeof Catalogs.append>[0],
  catalogId: Id<'mcpCatalogs'>,
  names: string[],
) {
  return Catalogs.append(ctx, {
    catalogId,
    tools: names.map((name, order) => ({
      name,
      order,
      bytes: 1,
      definitionRef: `blob-${name}` as Id<'_storage'>,
    })),
  })
}
