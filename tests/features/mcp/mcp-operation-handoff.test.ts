import {
  operationOutput,
  resumeOperations,
  settle,
  waitForOperation,
} from '@cv/convex/model/mcp/operations/actions'
import { pending, reserve } from '@cv/convex/model/mcp/operations/records'
import { connected, updateStatus } from '@cv/convex/model/mcp/runtime'
import { _getExecution } from '@cv/convex/model/mcp/servers'
import { insertMessage } from '@cv/convex/model/messageContents'
import {
  ProviderStreamFailure,
  consumeProviderStep,
} from '@cv/convex/model/stream/engineStep'
import { STEP_DEADLINE_GRACE_MS } from '@cv/convex/model/stream/engineWatchdog'
import { _claim, _continue, _handoff } from '@cv/convex/model/stream/lifecycle'
import { cleanUpOffloadedOutputs } from '@cv/convex/model/stream/lifecycleCleanup'
import { _getProviderHistory } from '@cv/convex/model/stream/reads'
import { createExternalMcpTool } from '@cv/convex/model/tool/mcp'
import { sidecarAuthentication } from '@cv/sidecar/auth'
import { mcpOperationRoutes } from '@cv/sidecar/mcp/external/operation-routes'
import { MockLanguageModelV4 } from 'ai/test'
import { afterEach, expect, spyOn, test } from 'bun:test'
import { getFunctionName } from 'convex/server'
import { Hono } from 'hono'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { mcpBackendFixture } from '~/tests/helpers/mcp-backend'
import { mcpText } from '~/tests/helpers/mcp-result'

const originalFetch = globalThis.fetch
const fixtures: Awaited<ReturnType<typeof mcpBackendFixture>>[] = []
afterEach(async () => {
  globalThis.fetch = originalFetch
  for (const item of fixtures.splice(0)) await item.sidecar.close()
})

async function fixture(drop?: string) {
  const result = await mcpBackendFixture()
  fixtures.push(result)
  const app = new Hono()
  app.use('*', sidecarAuthentication(process.env.SIDECAR_SECRET))
  app.route(
    '/mcp-ext/operations',
    mcpOperationRoutes(() => result.sidecar.operations),
  )
  app.post('/mcp-ext/connect', async (c) => {
    const input = await c.req.json()
    return c.json(
      await result.sidecar.registry.connect(input.scope, input.connection, input),
    )
  })
  let dropped = false
  let requests = 0
  globalThis.fetch = Object.assign(
    async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const url = new URL(String(input))
      requests++
      const response = await app.request(url.pathname, init)
      if (url.pathname.endsWith(`/${drop}`) && !dropped) {
        dropped = true
        throw new Error('Simulated HTTP response loss after dispatch')
      }
      return response
    },
    { preconnect: originalFetch.preconnect },
  )
  return { ...result, requestCount: () => requests }
}

function model(input: string) {
  return new MockLanguageModelV4({
    doStream: async () => ({
      stream: new ReadableStream({
        start(controller) {
          controller.enqueue({ type: 'stream-start', warnings: [] })
          controller.enqueue({
            type: 'tool-call',
            toolCallId: 'call-one',
            toolName: 'local_work',
            input,
          })
          controller.enqueue({
            type: 'finish',
            finishReason: { unified: 'tool-calls', raw: undefined },
            usage: {
              inputTokens: {
                total: 1,
                noCache: 1,
                cacheRead: 0,
                cacheWrite: 0,
              },
              outputTokens: { total: 1, text: 1, reasoning: 0 },
            },
          })
          controller.close()
        },
      }),
    }),
  })
}

test('handoff recovers one invocation after response loss and consumes user messages before continuation', async () => {
  const f = await fixture('start')
  const dispatchFile = path.join(f.sidecar.root, 'dispatches')
  const input = JSON.stringify({
    delay: 650,
    progressInterval: 20,
    dispatchFile,
  })
  const live = () =>
    _getExecution(f.ctx, {
      ...f.execution,
      agentId: f.agentId,
      sessionId: f.sessionId,
      serverKey: 'local',
      toolName: 'work',
    })
  const tool = await createExternalMcpTool(
    {
      name: 'local_work',
      serverId: 'local',
      toolName: 'work',
      inputSchema: '{"type":"object"}',
    },
    [],
    live,
    (runtimeId, key, bootId, generation) =>
      connected(f.ctx, { runtimeId, key, bootId, generation }),
    async () => ({ mode: 'unrestricted' as const }),
    undefined,
    { ctx: f.action, execution: f.execution, messageId: f.messageId },
  )
  const setup = {
    output: { _id: f.messageId, role: 'assistant', parts: [] },
    stream: {
      sessionId: f.sessionId,
      invokedBy: 'owner',
      command: { kind: 'invoke' },
    },
    agent: {},
    evalResult: {},
    resolved: { languageModel: model(input) },
    requestLog: {},
    messages: [{ role: 'user', content: 'Analyze the fixture' }],
    tools: { local_work: tool },
  } as unknown as Parameters<typeof consumeProviderStep>[2]
  let failure: unknown
  try {
    await consumeProviderStep(
      f.action,
      f.execution,
      setup,
      Date.now() - STEP_DEADLINE_GRACE_MS + 80,
    )
  } catch (error) {
    failure = error
  }
  expect(failure).toBeInstanceOf(ProviderStreamFailure)
  expect((failure as ProviderStreamFailure).deadlineHit).toBe(true)
  const [operation] = await pending(f.ctx, f.execution)
  expect(operation.state).toBe('running')
  expect(
    ((await f.db.get(f.contentId))?.parts as Array<{ type: string }>).filter(
      (part) => part.type.startsWith('tool-'),
    ),
  ).toMatchObject([{ state: 'input-available', toolCallId: 'call-one' }])
  expect(await _handoff(f.ctx, f.execution)).toBe(true)
  const next = { ...f.execution, generation: 2 }
  expect(await _claim(f.ctx, next)).not.toBeNull()
  await f.db.patch(next.streamId, { contextBoundaryCreationTime: 0 })
  const { messageId: interjectionId } = await insertMessage(
    f.ctx,
    {
      sessionId: f.sessionId,
      sender: { type: 'user', id: 'owner' as never },
      role: 'user',
      status: 'done',
    },
    [{ type: 'text', text: 'Change direction before continuing.' }],
  )
  // Undelivered tool output must keep its original processing message.
  expect(await _continue(f.ctx, next)).toBe(true)
  expect((await f.db.get(next.streamId))?.state).toMatchObject({
    processingMessageId: f.messageId,
  })
  expect(await resumeOperations(f.action, next, Date.now() + 3000)).toBe(true)
  expect(await readFile(dispatchFile, 'utf8')).toBe('1\n')
  expect(
    ((await f.db.get(f.contentId))?.parts as Array<{ type: string }>).filter(
      (part) => part.type.startsWith('tool-'),
    ),
  ).toMatchObject([
    {
      state: 'output-available',
      output: {
        kind: 'mcp-result',
        result: {
          content: [
            { type: 'text', text: expect.stringContaining('"count":1') },
          ],
        },
      },
    },
  ])
  expect(await pending(f.ctx, next)).toEqual([])
  const history = await _getProviderHistory(f.ctx, next)
  expect(history.map((message) => message._id)).toContain(interjectionId)
  expect(
    history.find((message) => message._id === f.messageId)?.parts,
  ).toContainEqual(
    expect.objectContaining({
      type: 'tool-local_work',
      state: 'output-available',
    }),
  )
  expect((await f.db.get(next.streamId))?.contextBoundaryMessageId).toBe(
    interjectionId,
  )
}, 10_000)

test('lost result response preserves full output and serves completed backend retries', async () => {
  const f = await fixture('result')
  const text = 'retained output '.repeat(1000)
  const operation = await reserve(f.ctx, {
    ...f.args,
    args: JSON.stringify({ output: text }),
  })
  const result = await waitForOperation(f.action, f.execution, operation._id, {
    pollMs: 10,
    deadlineAt: Date.now() + 2000,
  })
  expect(result?.state).toBe('completed')
  expect(result?.outputRef).toBeDefined()
  expect(f.rows('offloadedOutputs')).toMatchObject([
    { storageId: result!.outputRef, messageId: f.messageId },
  ])
  expect(mcpText(await operationOutput(f.action, result!))).toBe(text)
  const requests = f.requestCount()
  const replay = await waitForOperation(f.action, f.execution, operation._id)
  expect(mcpText(await operationOutput(f.action, replay!))).toBe(text)
  expect(f.requestCount()).toBe(requests)
  expect(
    (
      await f.sidecar.operations.status({
        id: operation._id,
        scope: operation.scope,
      })
    )?.acknowledged,
  ).toBe(true)
}, 10_000)

test('stores small MCP results with reserved keys outside the transcript', async () => {
  const f = await fixture()
  const operation = await reserve(f.ctx, {
    ...f.args,
    args: JSON.stringify({ includeSchema: true }),
  })
  const result = await waitForOperation(f.action, f.execution, operation._id, {
    pollMs: 10,
    deadlineAt: Date.now() + 2000,
  })
  expect(result?.state).toBe('completed')
  expect(result?.outputRef).toEqual(expect.any(String))
  expect((await f.db.get(f.contentId))?.parts).toContainEqual(
    expect.objectContaining({
      output: expect.objectContaining({ kind: 'mcp-result-preview' }),
      outputRef: result?.outputRef,
    }),
  )
  expect(await operationOutput(f.action, result!)).toMatchObject({
    result: { structuredContent: { example: { $schema: 'urn:fixture' } } },
  })
}, 10_000)

test.each(['store', 'track', 'observe'] as const)(
  'completed result %s errors surface and recover without redispatching',
  async (stage) => {
    const f = await fixture()
    const dispatchFile = path.join(f.sidecar.root, 'dispatches')
    const text = 'retained result '.repeat(1000)
    const operation = await reserve(f.ctx, {
      ...f.args,
      args: JSON.stringify({ output: text, dispatchFile }),
    })
    const failure = new Error('Completed result persistence failed')
    const runMutation = f.action.runMutation
    const mutate = spyOn(f.action, 'runMutation').mockImplementation(
      async (ref, args) => {
        const target = getFunctionName(ref)
        const update = args as { state?: string } | undefined
        const savingCompletedResult =
          target === 'mcpOperations:_observe' && update?.state === 'completed'
        if (stage === 'track' && target === 'streams:_trackOffloadedOutput')
          throw failure
        if (stage === 'observe' && savingCompletedResult) throw failure
        return runMutation(ref, args)
      },
    )
    const store = spyOn(f.action.storage, 'store')
    if (stage === 'store') store.mockRejectedValue(failure)
    try {
      await expect(
        waitForOperation(f.action, f.execution, operation._id, {
          pollMs: 10,
          deadlineAt: Date.now() + 2000,
        }),
      ).rejects.toBe(failure)
    } finally {
      mutate.mockRestore()
      store.mockRestore()
    }
    expect(f.blobs.size).toBe(stage === 'observe' ? 1 : 0)
    const access = { id: operation._id, scope: operation.scope }
    expect(await f.sidecar.operations.status(access)).toMatchObject({
      state: 'completed',
    })
    expect((await f.sidecar.operations.status(access))?.acknowledged).not.toBe(
      true,
    )
    const result = await waitForOperation(f.action, f.execution, operation._id)
    expect(mcpText(await operationOutput(f.action, result!))).toBe(text)
    expect(await readFile(dispatchFile, 'utf8')).toBe('1\n')
    await cleanUpOffloadedOutputs(f.ctx, f.execution.streamId)
    expect(f.blobs.size).toBe(1)
    expect(f.rows('offloadedOutputs')).toHaveLength(0)
  },
  10_000,
)

test('Stop persists cancellation even with no watcher, including before dispatch', async () => {
  const f = await fixture()
  const operation = await reserve(f.ctx, f.args)
  const { stopExecution } = await import('@cv/convex/model/stream/stop')
  await stopExecution(f.ctx, (await f.ctx.db.get(f.execution.streamId))!)
  await settle(f.action, { operationId: operation._id })
  const status = await f.sidecar.operations.start({
    ...f.sidecar.input,
    id: operation._id,
    scope: operation.scope,
    bootId: operation.bootId,
    generation: operation.generation,
  })
  expect(status.state).toBe('cancelled')
}, 10_000)

test('sidecar boot loss produces a terminal unknown outcome without starting the toolkit again', async () => {
  const f = await fixture()
  const operation = await reserve(f.ctx, {
    ...f.args,
    bootId: 'boot-mismatch',
  }).catch(() => null)
  expect(operation).toBeNull()
  const actual = await reserve(f.ctx, f.args)
  await f.sidecar.registry.disconnect(actual.scope)
  const lost = await waitForOperation(f.action, f.execution, actual._id, {
    pollMs: 10,
    deadlineAt: Date.now() + 2000,
  })
  expect(lost?.state).toBe('lost')
  expect(lost?.error).toContain('unknown')
}, 10_000)

test('a dispatched call never replays after its connection is replaced', async () => {
  const f = await fixture()
  const dispatchFile = path.join(f.sidecar.root, 'dispatches')
  const args = { delay: 5000, dispatchFile }
  const operation = await reserve(f.ctx, { ...f.args, args: JSON.stringify(args) })
  await f.sidecar.operations.start({ ...f.sidecar.input, id: operation._id, args })
  const { untilOperation } = await import('~/tests/helpers/mcp-operations')
  await untilOperation(async () =>
    (await readFile(dispatchFile, 'utf8').catch(() => '')) === '1\n'
  )
  await f.sidecar.registry.disconnect(operation.scope)
  await updateStatus(f.ctx, {
    runtimeId: operation.runtimeId,
    key: operation.scope.key,
    state: 'lost',
    reason: 'Connection closed.',
  })
  const tool = await createExternalMcpTool(
    {
      name: f.args.name,
      serverId: f.args.serverKey,
      toolName: f.args.toolName,
      inputSchema: '{"type":"object"}',
    },
    [],
    () => _getExecution(f.ctx, { ...f.args, sessionId: f.sessionId, agentId: f.agentId }),
    (runtimeId, key, bootId, generation) =>
      connected(f.ctx, { runtimeId, key, bootId, generation }),
    undefined,
    undefined,
    { ctx: f.action, execution: f.execution, messageId: f.messageId },
  )
  const options = { messages: [], context: {} }
  await expect(tool.execute!({ dispatchFile }, { ...options, toolCallId: 'recovery' }))
    .rejects.toThrow('This call was not sent')
  expect(f.sidecar.registry.list()[0]?.scope.key).not.toBe(operation.scope.key)
  await expect(tool.execute!(args, { ...options, toolCallId: operation.toolCallId }))
    .rejects.toThrow('Outcome may be unknown')
  expect(f.rows('mcpOperations')).toHaveLength(1)
  expect(await readFile(dispatchFile, 'utf8')).toBe('1\n')

  await tool.execute!({ dispatchFile }, { ...options, toolCallId: 'fresh' })
  expect(await readFile(dispatchFile, 'utf8')).toBe('1\n1\n')
}, 10_000)

test('a lost acknowledgement response is retried from durable completion without another invocation', async () => {
  const f = await fixture('acknowledge')
  const operation = await reserve(f.ctx, f.args)
  const result = await waitForOperation(f.action, f.execution, operation._id, {
    pollMs: 10,
    deadlineAt: Date.now() + 2000,
  })
  expect(result?.state).toBe('completed')
  expect((await f.ctx.db.get(operation._id))?.acknowledged).toBe(false)
  expect(
    (
      await f.sidecar.operations.status({
        id: operation._id,
        scope: operation.scope,
      })
    )?.acknowledged,
  ).toBe(true)
  await settle(f.action, { operationId: operation._id })
  expect((await f.ctx.db.get(operation._id))?.acknowledged).toBe(true)
  expect(
    JSON.parse(mcpText(await operationOutput(f.action, result!))).count,
  ).toBe(1)
}, 10_000)

test('Stop reaches an already dispatched tool without retaining its original watcher', async () => {
  const f = await fixture()
  const cancelFile = path.join(f.sidecar.root, 'cancelled')
  const dispatchFile = path.join(f.sidecar.root, 'dispatches')
  const operation = await reserve(f.ctx, {
    ...f.args,
    args: JSON.stringify({ delay: 1000, cancelFile, dispatchFile }),
  })
  const abort = new AbortController()
  const watcher = waitForOperation(f.action, f.execution, operation._id, {
    signal: abort.signal,
    pollMs: 10,
  })
  const { untilOperation } = await import('~/tests/helpers/mcp-operations')
  await untilOperation(
    async () =>
      (await readFile(dispatchFile, 'utf8').catch(() => '')) === '1\n',
  )
  abort.abort('watcher detached')
  expect(await watcher).toBeNull()
  const { stopExecution } = await import('@cv/convex/model/stream/stop')
  await stopExecution(f.ctx, (await f.ctx.db.get(f.execution.streamId))!)
  await settle(f.action, { operationId: operation._id })
  await untilOperation(
    async () =>
      (await readFile(cancelFile, 'utf8').catch(() => '')) === 'cancelled\n',
  )
  expect((await f.ctx.db.get(operation._id))?.state).toBe('cancelled')
}, 10_000)

test('the tool wrapper serves a completed retry after session loss without reconnecting or invoking again', async () => {
  const f = await fixture()
  const operation = await reserve(f.ctx, f.args)
  const result = await waitForOperation(f.action, f.execution, operation._id, {
    pollMs: 10,
    deadlineAt: Date.now() + 2000,
  })
  expect(result?.state).toBe('completed')
  await f.sidecar.registry.disconnect(operation.scope)
  const requests = f.requestCount()
  const tool = await createExternalMcpTool(
    {
      name: 'local_work',
      serverId: 'local',
      toolName: 'work',
      inputSchema: '{"type":"object"}',
    },
    [],
    async () => {
      throw new Error('Completed retry must not authorize a new connection')
    },
    undefined,
    undefined,
    undefined,
    { ctx: f.action, execution: f.execution, messageId: f.messageId },
  )
  if (typeof tool.needsApproval !== 'function')
    throw new Error('Expected MCP approval policy')
  expect(
    await tool.needsApproval(
      {},
      { toolCallId: 'call-one', messages: [], context: {} },
    ),
  ).toBe(false)
  await expect(
    tool.needsApproval(
      { changed: true },
      { toolCallId: 'call-one', messages: [], context: {} },
    ),
  ).rejects.toThrow('changed arguments')
  const output = await tool.execute!(
    {},
    { toolCallId: 'call-one', messages: [], context: {} },
  )
  expect(JSON.parse(mcpText(output)).count).toBe(1)
  expect(f.requestCount()).toBe(requests)
}, 10_000)

test('deleting an owning message reclaims its blobs and sidecar journal through durable cleanup', async () => {
  const f = await fixture()
  const operation = await reserve(f.ctx, {
    ...f.args,
    args: JSON.stringify({ output: 'large output '.repeat(1000) }),
  })
  expect(
    (
      await waitForOperation(f.action, f.execution, operation._id, {
        pollMs: 10,
        deadlineAt: Date.now() + 2000,
      })
    )?.outputRef,
  ).toBeDefined()
  const { deleteVersions } = await import('@cv/convex/model/messageContents')
  await deleteVersions(f.ctx, f.messageId)
  await settle(f.action, { operationId: operation._id })
  expect(await f.ctx.db.get(operation._id)).toBeNull()
  expect(f.blobs.size).toBe(0)
  expect((await f.sidecar.operations.list(null, 64)).items).toEqual([])
}, 10_000)
