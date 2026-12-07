import type { Id } from '@cv/convex/_generated/dataModel'
import {
  connected,
  control,
  owned,
  runtimeScope,
  updateStatus,
} from '@cv/convex/model/mcp/runtime'
import { _getExecution } from '@cv/convex/model/mcp/servers'
import type { McpBrokerContext } from '@cv/convex/model/tool/mcpBroker'
import { createMcpBrokerTools } from '@cv/convex/model/tool/mcpBroker'
import { createMcpProtocolTools } from '@cv/convex/model/tool/mcpProtocol'
import { configureComponent } from '@cv/convex/model/toolkits/components'
import { publish } from '@cv/convex/model/toolkits/publication'
import { select } from '@cv/convex/model/toolkits/selection'
import { bindings } from '@cv/convex/model/toolkits/views'
import { mcpCatalogRoutes } from '@cv/sidecar/mcp/external/catalog-routes'
import { CatalogSnapshots } from '@cv/sidecar/mcp/external/catalog-snapshots'
import { externalMcpRoutes } from '@cv/sidecar/mcp/external/handlers'
import { mcpOperationRoutes } from '@cv/sidecar/mcp/external/operation-routes'
import { mcpRegistry } from '@cv/sidecar/mcp/external/registry'
import {
  inspectToolkit,
  toolkitConnections,
} from '@cv/sidecar/toolkits/manifest'
import { expect, test } from 'bun:test'
import { Hono } from 'hono'
import { mkdir, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { mcpBackendFixture } from '~/tests/helpers/mcp-backend'
import { mcpText } from '~/tests/helpers/mcp-result'
import { createTempDirectory } from '~/tests/helpers/temp-directory'

test('linked toolkit uses 250 tools without per-call approval and rechecks live access', async () => {
  const f = await mcpBackendFixture(
    new URL('../../fixtures/mcp/catalog.mjs', import.meta.url),
  )
  const original = globalThis.fetch
  const root = await createTempDirectory('cv-linked-runtime-')
  const app = new Hono()
  app.onError((cause, c) => c.json({ error: cause.message }, 500))
  app.route(
    '/mcp-ext/catalog',
    mcpCatalogRoutes(f.sidecar.registry, new CatalogSnapshots()),
  )
  app.route(
    '/mcp-ext/operations',
    mcpOperationRoutes(() => f.sidecar.operations),
  )
  app.post('/mcp-ext/connect', async (c) => {
    const input = await c.req.json()
    return c.json(
      await f.sidecar.registry.connect(input.scope, input.connection, input),
    )
  })
  globalThis.fetch = Object.assign(
    async (input: Parameters<typeof fetch>[0], init?: RequestInit) =>
      app.fetch(new Request(input, init)),
    { preconnect: original.preconnect },
  )
  try {
    await f.db.patch('owner', { subject: 'owner' })
    await mkdir(path.join(root, '.agents'))
    const file = path.join(root, '.agents/toolkit.json')
    const fixture = fileURLToPath(
      new URL('../../fixtures/mcp/catalog.mjs', import.meta.url),
    )
    await writeFile(
      file,
      JSON.stringify({
        name: 'Toolkit',
        mcpServers: {
          main: {
            command: process.execPath,
            args: ['--no-env-file', fixture],
            cwd: '${workspace}',
          },
        },
      }),
    )
    const snapshot = await inspectToolkit(root)
    const toolkitId = await publish(f.ctx, {
      subject: 'owner',
      root,
      revision: snapshot.revision,
      manifest: JSON.stringify(snapshot.manifest),
      connections: toolkitConnections(snapshot),
    })
    await select(f.ctx, { toolkitId, agentId: f.agentId, enabled: true })
    const targetRoot = path.join(root, 'target')
    await mkdir(targetRoot)
    const folder = await f.db.insert('sessionFolders', {
      ownerId: 'owner',
      name: 'Target',
      revision: 1,
      sources: [{ id: 'target', path: targetRoot, label: 'Target' }],
    })
    await f.db.patch(f.sessionId, { folderId: folder })
    const serverId = f
      .rows('mcpServers')
      .find((row) => row.toolkitId === toolkitId)!._id as Id<'mcpServers'>
    const context: McpBrokerContext = {
      operation: {
        ctx: f.action,
        execution: f.execution,
        messageId: f.messageId,
      },
      current: (serverKey, toolName) =>
        _getExecution(f.ctx, {
          ...f.execution,
          sessionId: f.sessionId,
          agentId: f.agentId,
          serverKey,
          toolName,
        }),
      connected: (runtimeId, key, bootId, generation) =>
        connected(f.ctx, { runtimeId, key, bootId, generation }),
    }
    const broker = await createMcpBrokerTools(context)
    const protocol = await createMcpProtocolTools(context)
    const needsToolApproval = broker.call_mcp_tool.needsApproval
    const needsProtocolApproval = protocol.mcp_protocol.needsApproval
    if (typeof needsToolApproval !== 'function')
      throw new Error('Missing tool approval policy')
    if (typeof needsProtocolApproval !== 'function')
      throw new Error('Missing protocol approval policy')
    const options = { toolCallId: 'search', messages: [], context: {} }
    const servers = (await broker.search_mcp_tools.execute!(
      { query: '', view: 'input', limit: 25, offset: 0, length: 1000 },
      options,
    )) as { servers: { name: string }[] }
    const server = servers.servers.find((row) => row.name !== 'Local')!.name
    const search = (await broker.search_mcp_tools.execute!(
      {
        server,
        query: 'tool_249',
        view: 'input',
        limit: 10,
        offset: 0,
        length: 1000,
      },
      options,
    )) as { tools: { name: string }[] }
    expect(search.tools).toHaveLength(1)
    expect((await f.db.get(serverId))?.catalogCount).toBe(250)
    const target = { tool: search.tools[0].name }
    expect(await needsToolApproval({ ...target, arguments: {} }, options)).toBe(
      false,
    )
    expect(
      await needsToolApproval(
        { ...target, arguments: { value: 'retained evidence' } },
        options,
      ),
    ).toBe(false)
    const prompt = { server, method: 'get_prompt' as const, name: 'analyze' }
    expect(await needsProtocolApproval(prompt, options)).toBe(false)
    expect(
      await needsProtocolApproval(
        { server, method: 'read_resource', uri: 'fixture://evidence' },
        options,
      ),
    ).toBe(false)
    const first = JSON.parse(
      mcpText(
        await broker.call_mcp_tool.execute!(
          { ...target, arguments: { value: 'retained evidence' } },
          { ...options, toolCallId: 'first' },
        ),
      ),
    )
    // A later call receives its own durable identity and the same persistent analysis process.
    const second = JSON.parse(
      mcpText(
        await broker.call_mcp_tool.execute!(
          { ...target, arguments: {} },
          { ...options, toolCallId: 'second' },
        ),
      ),
    )
    expect(second).toMatchObject({
      value: 'retained evidence',
      pid: first.pid,
      calls: 2,
    })
    const restriction = await f.db.insert('mcpTools', {
      serverId,
      name: 'tool_249',
      order: 0,
      enabled: false,
      allowInReadOnly: false,
    })
    const input = { ...target, arguments: {} }
    const nextCall = { ...options, toolCallId: 'restricted-call' }
    await expect(needsToolApproval(input, nextCall)).rejects.toThrow(
      'restricted',
    )
    await f.db.patch(restriction, { enabled: true })
    await f.db.patch(f.sessionId, { mode: 'plan' })
    await expect(
      broker.call_mcp_tool.execute!(input, nextCall),
    ).rejects.toThrow('not allowed in read-only mode')
    await f.db.patch(f.sessionId, { mode: 'normal' })
    await f.db.patch('owner', { role: 'user' })
    await expect(needsToolApproval(input, nextCall)).rejects.toThrow(
      'unavailable',
    )
    await expect(needsProtocolApproval(prompt, nextCall)).rejects.toThrow(
      'unavailable',
    )
    expect(f.rows('mcpOperations')).toHaveLength(2)
    await f.db.patch('owner', { role: 'admin' })
    await f.db.patch(f.agentId, { toolkitIds: [] })
    await expect(needsToolApproval(input, nextCall)).rejects.toThrow(
      'unavailable',
    )
    await expect(needsProtocolApproval(prompt, nextCall)).rejects.toThrow(
      'unavailable',
    )
    await expect(
      broker.call_mcp_tool.execute!(input, nextCall),
    ).rejects.toThrow('unavailable')
    await expect(
      protocol.mcp_protocol.execute!(prompt, nextCall),
    ).rejects.toThrow('unavailable')
    expect(f.rows('mcpOperations')).toHaveLength(2)
    await f.db.patch(f.agentId, { toolkitIds: [toolkitId] })
    await writeFile(file, JSON.stringify({ name: 'Replaced' }))
    await expect(
      broker.call_mcp_tool.execute!(
        { ...target, arguments: {} },
        { ...options, toolCallId: 'third' },
      ),
    ).rejects.toThrow('manifest changed')
    expect(
      f.sidecar.registry.list().filter((row) => row.scope.serverId !== 'local'),
    ).toHaveLength(0)
  } finally {
    globalThis.fetch = original
    await f.sidecar.close()
    await rm(root, { recursive: true, force: true })
  }
}, 30_000)

test('toolkit startup diagnostics survive cleanup and reconnect can publish an empty catalog', async () => {
  const f = await mcpBackendFixture()
  const root = await createTempDirectory('cv-toolkit-startup-')
  const original = globalThis.fetch
  const app = new Hono()
  app.route('/mcp-ext', externalMcpRoutes())
  globalThis.fetch = Object.assign(
    async (input: Parameters<typeof fetch>[0], init?: RequestInit) =>
      app.fetch(new Request(input, init)),
    { preconnect: original.preconnect },
  )
  const launcher = path.join(root, 'launch.mjs')
  let serverKey: string | undefined
  try {
    await f.db.patch('owner', { subject: 'owner' })
    await mkdir(path.join(root, '.agents'))
    await writeFile(
      path.join(root, '.agents/toolkit.json'),
      JSON.stringify({
        name: 'Repairable',
        mcpServers: {
          main: {
            command: process.execPath,
            args: ['--no-env-file', launcher, 'resource-only'],
          },
        },
      }),
    )
    await writeFile(
      launcher,
      `
      console.error('Missing build:', process.env.TEST_TOKEN)
      process.exitCode = 1
    `,
    )
    const snapshot = await inspectToolkit(root)
    const toolkitId = await publish(f.ctx, {
      subject: 'owner',
      root,
      revision: snapshot.revision,
      manifest: JSON.stringify(snapshot.manifest),
      connections: toolkitConnections(snapshot),
    })
    await select(f.ctx, { toolkitId, agentId: f.agentId, enabled: true })
    const [binding] = await bindings(f.ctx, { toolkitId })
    expect(binding.catalogCount).toBeUndefined()
    serverKey = binding.serverKey
    await configureComponent(f.ctx, {
      serverId: binding._id,
      enabled: true,
      secretEnv: { TEST_TOKEN: 'synthetic-private-token' },
    })
    const broker = await createMcpBrokerTools({
      operation: {
        ctx: f.action,
        execution: f.execution,
        messageId: f.messageId,
      },
      current: (serverKey) =>
        _getExecution(f.ctx, {
          ...f.execution,
          sessionId: f.sessionId,
          agentId: f.agentId,
          serverKey,
        }),
      connected: (runtimeId, key, bootId, generation) =>
        connected(f.ctx, { runtimeId, key, bootId, generation }),
      failed: (runtimeId, key, reason, startupStderr) =>
        updateStatus(f.ctx, {
          runtimeId,
          key,
          state: 'lost',
          reason,
          startupStderr,
        }),
    })
    const criteria = {
      query: '',
      view: 'input' as const,
      limit: 25,
      offset: 0,
      length: 1_000,
    }
    const options = { toolCallId: 'find-toolkit', messages: [], context: {} }
    async function listToolkitServer() {
      const page = (await broker.search_mcp_tools.execute!(
        criteria,
        options,
      )) as {
        servers: { name: string; count?: number; diagnostic?: string }[]
      }
      return page.servers.find((row) => row.name === 'Repairable: main')!
    }

    const pending = await listToolkitServer()
    expect(pending.count).toBeUndefined()
    expect(pending.diagnostic).toContain('Catalog not yet discovered')
    expect(pending.diagnostic).not.toContain('MCP settings')
    const input = { ...criteria, server: pending.name }
    const startupError = Promise.resolve(
      broker.search_mcp_tools.execute!(input, options),
    ).catch((error: unknown) => error)
    const failure = await startupError
    expect(failure).toBeInstanceOf(Error)
    expect((failure as Error).message).toContain('Connection closed')
    expect((failure as Error).message).toContain('Toolkits settings')
    expect(failure).not.toHaveProperty('stderr')
    const failed = await listToolkitServer()
    expect(failed.count).toBeUndefined()
    expect(failed.diagnostic).toContain('Startup failed')
    expect(failed.diagnostic).toContain('Toolkits settings')
    expect(failed.diagnostic).not.toContain('Missing build')

    const runtimeId = f
      .rows('mcpRuntimes')
      .find((row) => row.serverKey === serverKey)!._id as Id<'mcpRuntimes'>
    const failedScope = runtimeScope(await owned(f.ctx, { runtimeId }))
    await mcpRegistry.disconnect(failedScope)
    expect(await owned(f.ctx, { runtimeId })).toMatchObject({
      state: 'lost',
      startupStderr: 'Missing build: [redacted]\n',
    })
    const otherOwner = { ...f.ctx, userId: 'other' as Id<'users'> }
    await expect(owned(otherOwner, { runtimeId })).rejects.toThrow('Not found')

    const recovered = new URL(
      '../../fixtures/mcp/protocol.mjs',
      import.meta.url,
    )
    await writeFile(launcher, `import ${JSON.stringify(recovered.href)}`)
    await control(f.ctx, { runtimeId, reconnect: true })
    const reconnecting = await owned(f.ctx, { runtimeId })
    expect(reconnecting).toMatchObject({
      state: 'connecting',
      sessionId: f.sessionId,
    })
    expect(reconnecting.key).not.toBe(failedScope.key)
    expect(reconnecting.startupStderr).toBeUndefined()
    expect((await listToolkitServer()).diagnostic).toContain(
      'Catalog not yet discovered',
    )
    expect(
      await broker.search_mcp_tools.execute!(input, options),
    ).toMatchObject({ tools: [], total: 0 })
    expect(await listToolkitServer()).toMatchObject({ count: 0 })
    expect((await listToolkitServer()).diagnostic).toBeUndefined()
    expect(await bindings(f.ctx, { toolkitId })).toMatchObject([
      { catalogCount: 0 },
    ])

    await configureComponent(f.ctx, {
      serverId: binding._id,
      enabled: true,
      secretEnv: { TEST_TOKEN: 'updated-synthetic-token' },
    })
    expect((await listToolkitServer()).count).toBeUndefined()
    const [updated] = await bindings(f.ctx, { toolkitId })
    expect(updated.catalogCount).toBeUndefined()
  } finally {
    globalThis.fetch = original
    for (const status of mcpRegistry.list()) {
      if (status.scope.serverId === serverKey) {
        await mcpRegistry.disconnect(status.scope)
      }
    }
    await f.sidecar.close()
    await rm(root, { recursive: true, force: true })
  }
}, 30_000)
