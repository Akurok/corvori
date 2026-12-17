import type { Id } from '@cv/convex/_generated/dataModel'
import { servers as namedServers } from '@cv/convex/model/mcp/brokerAccess'
import { connected, updateStatus } from '@cv/convex/model/mcp/runtime'
import { cleanup } from '@cv/convex/model/mcp/runtimeActions'
import { _getExecution } from '@cv/convex/model/mcp/servers'
import { createMcpBrokerTools } from '@cv/convex/model/tool/mcpBroker'
import { configureComponent } from '@cv/convex/model/toolkits/components'
import { publish } from '@cv/convex/model/toolkits/publication'
import { select } from '@cv/convex/model/toolkits/selection'
import { mcpResultSchema } from '@cv/core/types/mcp-result'
import { sidecarAuthentication } from '@cv/sidecar/auth'
import { mcpCatalogRoutes } from '@cv/sidecar/mcp/external/catalog-routes'
import { CatalogSnapshots } from '@cv/sidecar/mcp/external/catalog-snapshots'
import { mcpOperationRoutes } from '@cv/sidecar/mcp/external/operation-routes'
import {
  inspectToolkit,
  toolkitConnections,
} from '@cv/sidecar/toolkits/manifest'
import { expect } from 'bun:test'
import { Hono } from 'hono'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { mcpBackendFixture } from './mcp-backend'
import { untilOperation } from './mcp-operations'

type Backend = Awaited<ReturnType<typeof mcpBackendFixture>>
type Actor = { sessionId: Id<'sessions'>; agentId: Id<'agents'> }
type SearchPage = {
  tools: { name: string; originalName: string; diagnostic?: string }[]
  nextCursor: string | null
}

/** Uses real backend model/actions and sidecar HTTP handlers, with an in-memory Convex adapter. */
export async function reaConformanceFixture(toolkit: string) {
  const f = await mcpBackendFixture()
  const root = await mkdtemp(path.join(tmpdir(), 'cv-rea-conformance-'))
  const pidDirectory = path.join(root, 'pids')
  await mkdir(pidDirectory)
  const originalFetch = globalThis.fetch
  const originalSecret = process.env.SIDECAR_SECRET
  process.env.SIDECAR_SECRET = 'rea-conformance-only'
  try {
    await f.sidecar.registry.disconnect(f.status.scope)
    mountSidecar(f)
    const snapshot = await inspectToolkit(toolkit)
    await f.db.patch('owner', { subject: 'owner' })
    const { toolkitId, serverId, serverKey } = await registerToolkit(
      f,
      snapshot,
      root,
    )
    return {
      ...f,
      root,
      snapshot,
      toolkitId,
      serverId,
      serverKey,
      turn: (actor: Actor = f) => createTurn(f, serverId, actor),
      flushCleanup: () => flushCleanup(f),
      target: (name: string) => createTarget(root, name),
      pids: async () =>
        (await readdir(pidDirectory)).map((file) =>
          Number(path.basename(file, '.pid')),
        ),
      close,
    }
  } catch (cause) {
    await close()
    throw cause
  }

  async function close() {
    globalThis.fetch = originalFetch
    if (originalSecret === undefined) delete process.env.SIDECAR_SECRET
    else process.env.SIDECAR_SECRET = originalSecret
    await f.sidecar.close()
    expect(f.sidecar.registry.list()).toEqual([])
    for (const file of await readdir(pidDirectory)) {
      const pid = Number(path.basename(file, '.pid'))
      await untilOperation(async () => !processAlive(pid))
    }
    expect(existsSync(f.sidecar.root)).toBe(false)
    await rm(root, { recursive: true, force: true })
    expect(existsSync(root)).toBe(false)
  }
}

async function registerToolkit(
  f: Backend,
  snapshot: Awaited<ReturnType<typeof inspectToolkit>>,
  root: string,
) {
  const toolkitId = await publish(f.ctx, {
    subject: 'owner',
    root: snapshot.root,
    revision: snapshot.revision,
    manifest: JSON.stringify(snapshot.manifest),
    connections: toolkitConnections(snapshot),
  })
  const server = f
    .rows('mcpServers')
    .find((row) => row.toolkitId === toolkitId)!
  const serverId = server._id as Id<'mcpServers'>
  await configureComponent(f.ctx, {
    serverId,
    enabled: true,
    env: {
      HOME: root,
      XDG_CONFIG_HOME: root,
      XDG_CACHE_HOME: root,
      NODE_OPTIONS: `--import=${new URL('../fixtures/mcp/process-identity.mjs', import.meta.url).href}`,
      CORVORI_TEST_PID_DIR: path.join(root, 'pids'),
    },
  })
  await select(f.ctx, { toolkitId, agentId: f.agentId, enabled: true })
  return { toolkitId, serverId, serverKey: String(server.key) }
}

function mountSidecar(f: Backend) {
  const original = globalThis.fetch
  const app = new Hono()
  app.use('*', sidecarAuthentication(process.env.SIDECAR_SECRET))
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
  app.post('/mcp-ext/disconnect', async (c) => {
    await f.sidecar.registry.disconnect((await c.req.json()).scope)
    return c.json({ ok: true })
  })
  globalThis.fetch = Object.assign(
    async (input: Parameters<typeof fetch>[0], init?: RequestInit) =>
      app.fetch(new Request(input, init)),
    { preconnect: original.preconnect },
  )
}

async function createTurn(
  f: Backend,
  serverId: Id<'mcpServers'>,
  actor: Actor,
) {
  const { messageId, contentId, execution } = await insertTurn(f, actor)
  const broker = await createMcpBrokerTools({
    operation: { ctx: f.action, execution, messageId },
    current: (serverKey, toolName) =>
      _getExecution(f.ctx, { ...execution, ...actor, serverKey, toolName }),
    connected: (runtimeId, key, bootId, generation, initialization) =>
      connected(f.ctx, { runtimeId, key, bootId, generation, initialization }),
    failed: (runtimeId, key, reason, startupStderr) =>
      updateStatus(f.ctx, { runtimeId, key, state: 'lost', reason, startupStderr }),
  })
  return {
    execution,
    messageId,
    contentId,
    broker,
    ...brokerCalls(
      broker,
      (await namedServers(f.ctx, execution)).find(
        (row) => row.recordId === serverId,
      )!.name,
    ),
  }
}

async function insertTurn(f: Backend, actor: Actor) {
  const messageId = (await f.db.insert('messages', {
    sessionId: actor.sessionId,
    selectedVersion: 1,
    versionCount: 1,
    role: 'assistant',
    status: 'processing',
  })) as Id<'messages'>
  const contentId = (await f.db.insert('messageContents', {
    messageId,
    sessionId: actor.sessionId,
    version: 1,
    segmentIndex: 0,
    parts: [],
  })) as Id<'messageContents'>
  const streamId = (await f.db.insert('streams', {
    ...actor,
    invokedBy: 'owner',
    generation: 1,
    attempt: 0,
    command: { kind: 'invoke' },
    leaseExpiresAt: Date.now() + 300_000,
    state: {
      phase: 'streaming',
      processingMessageId: messageId,
      processingContentId: contentId,
    },
  })) as Id<'streams'>
  const execution = { streamId, generation: 1 }
  return { messageId, contentId, execution }
}

function brokerCalls(
  broker: Awaited<ReturnType<typeof createMcpBrokerTools>>,
  server: string,
) {
  const options = { toolCallId: 'search', messages: [], context: {} }
  async function search(query = '', cursor?: string) {
    const result = await broker.search_mcp_tools.execute!(
      {
        server,
        query,
        cursor,
        view: 'input',
        limit: 25,
        offset: 0,
        length: 32_768,
      },
      options,
    )
    return (typeof result === 'string'
      ? JSON.parse(result)
      : result) as SearchPage
  }
  async function invoke(
    name: string,
    args: Record<string, unknown> = {},
    callId: string = crypto.randomUUID(),
    abortSignal?: AbortSignal,
  ) {
    const target = (await search(name)).tools.find(
      (tool) => tool.originalName === name,
    )
    if (!target) throw new Error(`REA tool is missing: ${name}`)
    return mcpResultSchema.parse(
      await broker.call_mcp_tool.execute!(
        { tool: target.name, arguments: args },
        { ...options, toolCallId: callId, abortSignal },
      ),
    )
  }
  return { search, invoke }
}

async function flushCleanup(f: Backend) {
  for (const row of [...f.rows('mcpCleanups')])
    await cleanup(f.action, { cleanupId: row._id as Id<'mcpCleanups'> })
  expect(f.rows('mcpCleanups')).toEqual([])
}

async function createTarget(root: string, name: string) {
  const target = path.join(root, name)
  await mkdir(target)
  await writeFile(
    path.join(target, 'package.json'),
    JSON.stringify({ name, version: '1.0.0', main: 'main.cjs' }),
  )
  await writeFile(
    path.join(target, 'main.cjs'),
    `module.exports = function ${name}() { return fetch('https://example.invalid/${name}') }`,
  )
  return target
}

/** Reads canonical structured data; tool-reported errors stay distinguishable. */
export function reaData(output: ReturnType<typeof mcpResultSchema.parse>) {
  expect(output.result.isError).not.toBe(true)
  return (
    output.result.structuredContent ??
    JSON.parse(String(output.result.content[0].text))
  )
}

export type ReaFixture = Awaited<ReturnType<typeof reaConformanceFixture>>

export function processAlive(pid: number) {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}
