import type { Id } from '@cv/convex/_generated/dataModel'
import { search, selectServer } from '@cv/convex/model/mcp/brokerAccess'
import { assignName, findName } from '@cv/convex/model/mcp/brokerNames'
import { replaceAll } from '@cv/convex/model/mcp/servers'
import { select } from '@cv/convex/model/toolkits/selection'
import { expect, test } from 'bun:test'
import { skillsDatabase } from '~/tests/helpers/skills-db'
import { fixture } from '~/tests/helpers/toolkit-activation'

const session = 'chat' as Id<'sessions'>

test('an unbound component key is ambiguous when a standalone server uses it', async () => {
  const f = await fixture()
  const selection = { toolkitId: f.toolkitId, agentId: f.agentId }
  await select(f.ctx, { ...selection, enabled: true })
  await replaceAll(f.ctx, {
    servers: [{
      key: 'standalone',
      label: 'main',
      url: '',
      command: 'fixture',
      transport: 'stdio',
      enabled: true,
      brokerEnabled: true,
    }],
  })
  await f.db.patch(f.agentId, { tools: ['mcp_server:standalone'] })
  const short = { ...f.execution, server: 'main' }
  await expect(selectServer(f.ctx, short)).rejects.toThrow(
    'Ambiguous MCP server name',
  )
  expect(f.rows('mcpBrokerNames')).toHaveLength(0)
  const page = await search(f.ctx, { ...f.execution, query: 'main', limit: 10 })
  if (!('servers' in page)) throw new Error('Expected server results')
  expect(page.servers.map((row) => row.name).sort()).toEqual(['main', 'main_1'])
  const toolkit = page.servers.find((row) => row.label === 'Fixture: main')!
  expect(await selectServer(f.ctx, { ...short, server: toolkit.name })).toEqual(
    {
      recordId: f.server._id,
      name: toolkit.name,
    },
  )
  await select(f.ctx, { ...selection, enabled: false })
  await expect(selectServer(f.ctx, { ...short, server: toolkit.name })).rejects
    .toThrow('unavailable')
  expect(f.rows('mcpRuntimes')).toHaveLength(0)
})

test('duplicate native names receive stable suffixes without stealing literal suffixed names', async () => {
  const { ctx, rows } = skillsDatabase()
  expect(
    await assignName(ctx, session, 'tool', 'native-suffix', 'analyze_1'),
  ).toBe('analyze_1')
  expect(await assignName(ctx, session, 'tool', 'one', 'analyze')).toBe(
    'analyze',
  )
  expect(await assignName(ctx, session, 'tool', 'two', 'analyze')).toBe(
    'analyze_2',
  )
  expect(await assignName(ctx, session, 'tool', 'three', 'analyze')).toBe(
    'analyze_3',
  )
  expect(await assignName(ctx, session, 'tool', 'two', 'renamed')).toBe(
    'analyze_2',
  )
  expect(rows('mcpBrokerNames')).toHaveLength(4)
  expect((await findName(ctx, session, 'tool', 'analyze_2'))?.target).toBe(
    'two',
  )
})

test('replaced targets reserve new names; sessions and name kinds are independent', async () => {
  const { ctx } = skillsDatabase()
  expect(await assignName(ctx, session, 'tool', 'old-catalog', 'inspect')).toBe(
    'inspect',
  )
  expect(await assignName(ctx, session, 'tool', 'new-catalog', 'inspect')).toBe(
    'inspect_1',
  )
  expect((await findName(ctx, session, 'tool', 'inspect'))?.target).toBe(
    'old-catalog',
  )
  expect(await assignName(ctx, session, 'server', 'server', 'inspect')).toBe(
    'inspect',
  )
  expect(
    await assignName(
      ctx,
      'child' as Id<'sessions'>,
      'tool',
      'other',
      'inspect',
    ),
  ).toBe('inspect')
  expect(
    await findName(ctx, 'child' as Id<'sessions'>, 'tool', 'inspect_1'),
  ).toBeNull()
})
