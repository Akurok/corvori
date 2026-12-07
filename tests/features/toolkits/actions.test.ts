import type { Id } from '@cv/convex/_generated/dataModel'
import type {
  McpCatalogIdArgs,
  ToolkitCatalogQueueArgs,
} from '@cv/convex/validators/mcpCatalogs'
import {
  probeToolkitQueue,
  refreshCatalog,
} from '@cv/convex/model/mcp/catalogs/actions'
import { configureComponent } from '@cv/convex/model/toolkits/components'
import { testConnection } from '@cv/convex/model/toolkits/catalogs'
import { bindings, list } from '@cv/convex/model/toolkits/views'
import { discover, link, refresh } from '@cv/convex/model/toolkits/actions'
import { previewSkills } from '@cv/convex/model/toolkits/skillPreview'
import { expect, test } from 'bun:test'
import { getFunctionName } from 'convex/server'
import { mkdir, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { toolkitActionsFixture } from '~/tests/helpers/toolkit-actions'

test('public actions discover without launching and refresh applies the latest validated snapshot', async () => {
  const f = await toolkitActionsFixture()
  const { root, action } = f
  try {
    await mkdir(path.join(root, '.agents'))
    const file = path.join(root, '.agents/toolkit.json')
    await writeFile(file, '{"name":"Before"}')
    const disabled = {
      id: 'off',
      path: `${root}/disabled`,
      label: 'Off',
      discoverToolkits: false,
    }
    const enabled = {
      id: 'on',
      path: root,
      label: 'On',
      discoverToolkits: true,
    }
    const folderId = await f.db.insert('sessionFolders', {
      ownerId: 'owner',
      name: 'Project',
      revision: 1,
      sources: [disabled, { ...enabled, discoverToolkits: false }],
    })
    const childFolderId = await f.db.insert('sessionFolders', {
      ownerId: 'owner',
      parentId: folderId,
      name: 'Child',
      revision: 0,
      sources: [],
    })
    const sessionId = await f.db.insert('sessions', {
      ownerId: 'owner',
      folderId: childFolderId,
    })
    await f.db.insert('userSessions', {
      sessionId,
      userId: 'owner',
      role: 'owner',
    })
    expect(await discover(action, sessionId as never)).toEqual([])
    await f.db.patch(folderId, { sources: [disabled, enabled] })

    const candidates = await discover(action, sessionId as never)
    expect(candidates).toHaveLength(1)
    expect(candidates[0].snapshot?.manifest.name).toBe('Before')
    expect(await f.db.get(folderId)).toMatchObject({
      revision: 1,
      sources: [disabled, enabled],
    })
    expect(f.rows('toolkits')).toHaveLength(0)
    const id = await link(action, root)
    expect(f.rows('toolkits')).toHaveLength(1)
    expect(f.rows('mcpRuntimes')).toHaveLength(0)
    const directory = path.join(root, '.agents/skills/review')
    await mkdir(directory, { recursive: true })
    await writeFile(
      path.join(directory, 'SKILL.md'),
      '---\nname: review\ndescription: Review evidence\n---\nInstructions',
    )
    const components = await previewSkills(action, {
      toolkitId: id,
      offset: 0,
    })
    expect(components.entries[0].name).toBe('review')
    expect(components.nextOffset).toBeNull()
    await writeFile(file, '{"name":"Proposed"}')
    expect(await refresh(action, id)).toEqual({
      toolkitId: id,
      changed: true,
    })
    expect(f.rows('toolkits')[0]).toMatchObject({
      name: 'Proposed',
      status: 'ready',
    })
    expect(await refresh(action, id)).toEqual({
      toolkitId: id,
      changed: false,
    })
    await writeFile(file, '{"name":"Changed again"}')
    expect((await refresh(action, id)).changed).toBe(true)
    expect(f.rows('toolkits')[0].name).toBe('Changed again')
    expect(f.rows('toolkits')[0]).not.toHaveProperty('candidate')
    await rm(file)
    await expect(refresh(action, id)).rejects.toThrow()
    expect(f.rows('toolkits')[0].status).toBe('missing')
  } finally {
    await f.dispose()
  }
})

test('link queues a server check and the owner can retry it before any session starts', async () => {
  const f = await toolkitActionsFixture()
  try {
    const launcher = path.join(f.root, 'server.mjs')
    const command = process.execPath
    const args = ['--no-env-file', launcher]
    await mkdir(path.join(f.root, '.agents'))
    await writeFile(
      path.join(f.root, '.agents/toolkit.json'),
      JSON.stringify({
        mcpServers: {
          main: { command, args },
          workspace: { command, args, cwd: '${workspace}' },
        },
      }),
    )
    await writeFile(
      launcher,
      "console.error('Build missing:', process.env.TEST_TOKEN); process.exitCode = 1",
    )
    const toolkitId = await link(f.action, f.root)
    const rows = await bindings(f.ctx, { toolkitId })
    const main = rows.find((row) => row.name === 'main')!
    const workspace = rows.find((row) => row.name === 'workspace')!
    const serverId = main._id
    await configureComponent(f.ctx, {
      serverId,
      enabled: true,
      secretEnv: { TEST_TOKEN: 'synthetic-probe-credential' },
    })
    function scheduledArgs<T>(name: string) {
      const matching = f.scheduled.filter(
        (job) => getFunctionName(job.reference as never) === name,
      )
      const job = matching.at(-1)
      expect(job).toBeDefined()
      return job!.args as T
    }

    const initial = scheduledArgs<ToolkitCatalogQueueArgs>(
      'actions/mcpCatalogs:_probeToolkitQueue',
    )
    expect(initial).toMatchObject({ serverIds: [main._id, workspace._id] })
    await expect(probeToolkitQueue(f.action, initial)).rejects.toThrow(
      'Connection closed',
    )
    await probeToolkitQueue(
      f.action,
      scheduledArgs<ToolkitCatalogQueueArgs>(
        'actions/mcpCatalogs:_probeToolkitQueue',
      ),
    )
    expect(await list(f.ctx, {})).toMatchObject([{ catalogFailed: true }])
    expect(await bindings(f.ctx, { toolkitId })).toMatchObject([
      { catalogStartupStderr: 'Build missing: [redacted]\n' },
      { requiresWorkspace: true, catalogChecking: false },
    ])
    const otherOwner = { ...f.ctx, userId: 'other' as Id<'users'> }
    await expect(bindings(otherOwner, { toolkitId })).rejects.toThrow(
      'Toolkit not found',
    )
    await expect(testConnection(otherOwner, { serverId })).rejects.toThrow(
      'MCP server not found',
    )
    await expect(
      testConnection(f.ctx, { serverId: workspace._id }),
    ).rejects.toThrow('requires a chat workspace')

    const fixture = new URL('../../fixtures/mcp/stateful.mjs', import.meta.url)
    await writeFile(launcher, `import ${JSON.stringify(fixture.href)}`)
    await testConnection(f.ctx, { serverId })
    const retry = scheduledArgs<McpCatalogIdArgs>('actions/mcpCatalogs:_probe')
    const jobs = f.scheduled.length
    await testConnection(f.ctx, { serverId })
    expect(f.scheduled).toHaveLength(jobs)
    expect(await bindings(f.ctx, { toolkitId })).toMatchObject([
      { catalogChecking: true },
      {},
    ])
    await refreshCatalog(f.action, retry.catalogId)
    const [checked, skipped] = await bindings(f.ctx, { toolkitId })
    expect(checked.catalogCount).toBe(1)
    expect(f.rows('mcpCatalogTools')).toMatchObject([{ name: 'counter' }])
    expect(checked.catalogError).toBeUndefined()
    expect(checked.catalogStartupStderr).toBeUndefined()
    expect(skipped.catalogCount).toBeUndefined()
    expect(f.rows('mcpRuntimes')).toHaveLength(0)
    expect(f.rows('mcpCatalogs')).toHaveLength(2)
  } finally {
    await f.dispose()
  }
}, 15_000)
