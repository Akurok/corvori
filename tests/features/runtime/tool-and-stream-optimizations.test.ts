import type { Id } from '@cv/convex/_generated/dataModel'
import type { ActionCtx, MutationCtx } from '@cv/convex/_generated/server'
import { _getExecution } from '@cv/convex/model/mcp/servers'
import { offloadToolOutputs } from '@cv/convex/model/stream/engineOutput'
import { createStreamPatcher } from '@cv/convex/model/stream/enginePatches'
import { finishProviderStep } from '@cv/convex/model/stream/engineProgress'
import type { PreparedStreamStep } from '@cv/convex/model/stream/engineSetup'
import { STOP_POLL_INTERVAL_MS, watchForStop } from '@cv/convex/model/stream/engineWatchdog'
import { _finishStep } from '@cv/convex/model/stream/lifecycleStepFinish'
import type { StreamContext } from '@cv/convex/model/stream/types'
import { guardFilesystemTool } from '@cv/convex/model/tool/filesystemGuard'
import { resolveToolManifest } from '@cv/convex/model/tool/manifest'
import { createMcpDefinitionCache } from '@cv/convex/model/tool/mcpDefinition'
import { prepareSessionTools } from '@cv/convex/model/tool/sessionTools'
import { mcpInputValidator } from '@cv/core/mcp-schema-validation'
import { mcpToolSelectionKey } from '@cv/core/mcp-tool-selection'
import { READ_FILE_TOOL_NAME } from '@cv/core/tool-names'
import { mcpServerSelection } from '@cv/core/types/mcp-catalog'
import { tool, type UIMessage } from 'ai'
import { describe, expect, test } from 'bun:test'
import { getFunctionName } from 'convex/server'
import { z } from 'zod'
import { skillsDatabase } from '~/tests/helpers/skills-db'

type Reference = Parameters<typeof getFunctionName>[0]

describe('B10/B11/B16 tool and stream optimizations', () => {
  test('B10: prepareSessionTools loads MCP definitions concurrently once per step and reuses blob cache across steps', async () => {
    const first = Promise.withResolvers<void>()
    const second = Promise.withResolvers<void>()
    const inFlight = new Set<string>()
    let maxConcurrent = 0
    const authCalls: string[] = []
    const storageCalls: string[] = []

    const makeBlob = (name: string) =>
      new Blob([
        JSON.stringify({
          name,
          description: `Tool ${name}`,
          inputSchema: JSON.stringify({
            type: 'object',
            properties: { query: { type: 'string' } },
          }),
          metadata: '{}',
        }),
      ])

    const ctx = {
      runQuery: async (ref: Reference, args: { definitionRef?: string }) => {
        if (getFunctionName(ref) === 'mcpCatalogs:_definitionAccess') {
          authCalls.push(args.definitionRef!)
          return true
        }
        throw new Error(`Unexpected query ${getFunctionName(ref)}`)
      },
      storage: {
        get: async (id: string) => {
          storageCalls.push(id)
          inFlight.add(id)
          maxConcurrent = Math.max(maxConcurrent, inFlight.size)
          if (inFlight.size === 2) {
            first.resolve()
            second.resolve()
          }
          await (id === 'def-a' ? first.promise : second.promise)
          inFlight.delete(id)
          return makeBlob(id === 'def-a' ? 'alpha' : 'beta')
        },
      },
    } as unknown as ActionCtx

    const server = {
      recordId: 'srv-1' as Id<'mcpServers'>,
      id: 'docs',
      label: 'Docs',
      transport: 'http' as const,
      url: 'https://docs.example.com/mcp',
      enabled: true,
      tools: [
        { name: 'alpha', definitionRef: 'def-a' },
        { name: 'beta', definitionRef: 'def-b' },
      ],
    }
    const agent = {
      _id: 'agent' as Id<'agents'>,
      ownerId: 'owner' as Id<'users'>,
      tools: [
        mcpToolSelectionKey(server, server.tools[0]),
        mcpToolSelectionKey(server, server.tools[1]),
      ],
    }
    const invoker = { _id: 'owner' as Id<'users'>, role: 'admin' as const }
    const session = {
      _id: 'session' as Id<'sessions'>,
      mode: 'normal' as const,
    }
    const manifest = resolveToolManifest({
      agent,
      invoker,
      session,
      settings: null,
      spawnableAgents: [],
      resources: { settings: null, mcpServers: [server] },
    })

    const data = {
      stream: {
        _id: 'stream' as Id<'streams'>,
        generation: 1,
        sessionId: session._id,
        invokedBy: invoker._id,
        command: { kind: 'invoke' as const },
      },
      session,
      agent,
      invoker,
      output: {
        _id: 'msg' as Id<'messages'>,
        _creationTime: 1,
        parts: [],
      },
      settings: null,
      mcpServers: [server],
    } as unknown as StreamContext

    const blobCache = createMcpDefinitionCache()
    const step1 = await prepareSessionTools(
      ctx,
      data,
      manifest,
      undefined,
      undefined,
      blobCache,
    )

    // Both blobs loaded in parallel, authorized once (not duplicated by frozenDefinitions), and read once
    expect(maxConcurrent).toBe(2)
    expect(authCalls).toEqual(['def-a', 'def-b'])
    expect(storageCalls).toEqual(['def-a', 'def-b'])
    expect(step1.wireDefinitions.map((d) => d.name)).toEqual([
      'docs_alpha',
      'docs_beta',
      'exec',
      'list',
      'info',
    ])

    // Step 2 re-authorizes each definitionRef once but serves the immutable blobs from cache (0 storage reads)
    authCalls.length = 0
    storageCalls.length = 0
    const step2 = await prepareSessionTools(
      ctx,
      { ...data, sessionCache: { tools: step1.frozen } } as unknown as StreamContext,
      manifest,
      undefined,
      undefined,
      blobCache,
    )
    expect(authCalls).toEqual(['def-a', 'def-b'])
    expect(storageCalls).toEqual([])
    expect(step2.wireDefinitions).toEqual(step1.wireDefinitions)
  })

  test('B10: mcpInputValidator caches compiled validators while isolating repeated $ids', () => {
    const schemaA = JSON.stringify({
      $id: 'https://example.com/cached-shared',
      type: 'object',
      properties: { count: { type: 'number' } },
    })
    const schemaB = JSON.stringify({
      $id: 'https://example.com/cached-shared',
      type: 'object',
      properties: { count: { type: 'string' } },
    })

    const first = mcpInputValidator(schemaA)
    const firstAgain = mcpInputValidator(schemaA)
    const second = mcpInputValidator(schemaB)

    expect(firstAgain).toBe(first)
    expect(second).not.toBe(first)
    expect(first({ count: 42 }).valid).toBe(true)
    expect(second({ count: 42 }).valid).toBe(false)
    expect(second({ count: '42' }).valid).toBe(true)
  })

  test('B11: guardFilesystemTool deduplicates _getFilesystemContext when needsApproval returns false, but rechecks when approval is required', async () => {
    let contextReads = 0
    const ctx = {
      runQuery: async (ref: Reference) => {
        if (getFunctionName(ref) === 'streams:_getFilesystemContext') {
          contextReads++
          return { agent: {}, workspace: { folderId: 'folder-1', revision: 1 } }
        }
        throw new Error(`Unexpected query ${getFunctionName(ref)}`)
      },
    } as unknown as ActionCtx

    let approvalRequired = false
    const inner = tool({
      inputSchema: z.object({ path: z.string() }),
      needsApproval: async () => approvalRequired,
      execute: async ({ path }) => `read:${path}`,
    })
    const guarded = guardFilesystemTool(
      READ_FILE_TOOL_NAME,
      inner,
      {
        sessionId: 'session' as Id<'sessions'>,
        ownerId: 'session' as Id<'sessions'>,
        workspaceId: 'ws-1',
        workspace: {
          workspaceId: 'ws-1',
          label: 'Repo',
          path: '/repo',
          folderId: 'folder-1',
          revision: 1,
        },
      },
      {
        ctx,
        execution: { streamId: 'stream' as Id<'streams'>, generation: 1 },
      },
    )

    const options = {
      toolCallId: 'call-1',
      messages: [],
      context: undefined,
      abortSignal: new AbortController().signal,
    }

    const needsApproval = guarded.needsApproval as unknown as (
      input: { path: string },
      opts: typeof options,
    ) => Promise<boolean>
    const execute = guarded.execute as unknown as (
      input: { path: string },
      opts: typeof options,
    ) => Promise<string>

    // Auto-approved path: needsApproval returns false -> execute reuses the just-verified context
    const needed1 = await needsApproval({ path: 'a.ts' }, options)
    expect(needed1).toBe(false)
    expect(await execute({ path: 'a.ts' }, options)).toBe('read:a.ts')
    expect(contextReads).toBe(1)

    // Approval-required path: execute MUST re-verify live filesystem context
    approvalRequired = true
    const needed2 = await needsApproval(
      { path: 'b.ts' },
      { ...options, toolCallId: 'call-2' },
    )
    expect(needed2).toBe(true)
    expect(
      await execute(
        { path: 'b.ts' },
        { ...options, toolCallId: 'call-2' },
      ),
    ).toBe('read:b.ts')
    expect(contextReads).toBe(3)
  })

  test('B11: _getExecution targets only the requested server and its credentials', async () => {
    const { rows, ctx } = skillsDatabase()
    rows('users').push({ _id: 'owner', role: 'admin' })
    rows('agents').push({
      _id: 'agent',
      ownerId: 'owner',
      tools: [mcpServerSelection({ id: 'alpha' })],
    })
    rows('sessions').push({ _id: 'session', ownerId: 'owner' })
    rows('sessionMembers').push({
      _id: 'member-1',
      sessionId: 'session',
      userId: 'owner',
    })
    rows('userSessions').push({
      _id: 'us-1',
      sessionId: 'session',
      userId: 'owner',
    })
    rows('streams').push({
      _id: 'stream',
      generation: 1,
      sessionId: 'session',
      agentId: 'agent',
      invokedBy: 'owner',
      state: { phase: 'streaming', processingMessageId: 'msg' },
    })
    rows('mcpServers').push(
      {
        _id: 'srv-a',
        ownerId: 'owner',
        key: 'alpha',
        label: 'Alpha',
        transport: 'http',
        url: 'https://alpha.example.com',
        enabled: true,
        brokerEnabled: true,
        order: 0,
      },
      {
        _id: 'srv-b',
        ownerId: 'owner',
        key: 'beta',
        label: 'Beta',
        transport: 'http',
        url: 'https://beta.example.com',
        enabled: true,
        brokerEnabled: true,
        order: 1,
      },
    )
    rows('mcpTools').push(
      { _id: 'tool-a', serverId: 'srv-a', name: 'search', order: 0 },
      { _id: 'tool-b', serverId: 'srv-b', name: 'other', order: 0 },
    )
    rows('credentials').push(
      { _id: 'cred-a', ownerId: 'owner', scope: 'mcp', ref: 'alpha', apiKey: 'key-a' },
      { _id: 'cred-b', ownerId: 'owner', scope: 'mcp', ref: 'beta', apiKey: 'key-b' },
    )

    const result = await _getExecution(ctx as unknown as MutationCtx, {
      agentId: 'agent' as Id<'agents'>,
      sessionId: 'session' as Id<'sessions'>,
      serverKey: 'alpha',
      toolName: 'search',
      streamId: 'stream' as Id<'streams'>,
      generation: 1,
    })

    expect(result).not.toBeNull()
    expect(result!.server.id).toBe('alpha')
    expect(result!.server.apiKey).toBe('key-a')
    expect(result!.readOnly).toBe(false)
  })

  test('B16: createStreamPatcher stays single-flight and flushes immediate updates without awaiting update()', async () => {
    const controller = new AbortController()
    const firstWrite = Promise.withResolvers<boolean>()
    const secondStarted = Promise.withResolvers<void>()
    const written: string[] = []
    let concurrent = 0
    let maxConcurrent = 0

    const patcher = createStreamPatcher(async (parts) => {
      concurrent++
      maxConcurrent = Math.max(maxConcurrent, concurrent)
      const label = (parts[0] as { text: string }).text
      written.push(label)
      if (written.length === 1) {
        await firstWrite.promise
      } else {
        secondStarted.resolve()
      }
      concurrent--
      return true
    }, controller)

    // First immediate write starts immediately; subsequent updates coalesce while in-flight
    patcher.update([{ type: 'text', text: 'first' }] as UIMessage['parts'], true)
    patcher.update([{ type: 'text', text: 'middle' }] as UIMessage['parts'], false)
    patcher.update([{ type: 'text', text: 'urgent' }] as UIMessage['parts'], true)

    await Promise.resolve()
    expect(written).toEqual(['first'])
    firstWrite.resolve(true)
    await secondStarted.promise
    await patcher.close()

    expect(maxConcurrent).toBe(1)
    expect(written).toEqual(['first', 'urgent'])
  })

  test('B16: offloadToolOutputs skips re-serializing unchanged inline outputs across ticks', async () => {
    let serializations = 0
    const output = {
      toJSON() {
        serializations++
        return { ok: true }
      },
    }
    const part = {
      type: 'tool-read_file',
      toolCallId: 'call-inline',
      state: 'output-available',
      output,
    } as unknown as UIMessage['parts'][number]
    const cache = new Map<string, unknown>()
    const ctx = {} as ActionCtx
    const execution = { streamId: 'stream' as Id<'streams'>, generation: 1 }
    const messageId = 'msg' as Id<'messages'>

    await offloadToolOutputs(ctx, [part], cache, execution, messageId)
    await offloadToolOutputs(ctx, [part], cache, execution, messageId)
    await offloadToolOutputs(ctx, [part], cache, execution, messageId)

    expect(serializations).toBe(1)

    // If the output reference changes, it re-evaluates
    const updatedPart = {
      ...part,
      output: {
        toJSON() {
          serializations++
          return { ok: true, changed: true }
        },
      },
    } as unknown as UIMessage['parts'][number]
    await offloadToolOutputs(ctx, [updatedPart], cache, execution, messageId)
    expect(serializations).toBe(2)
  })

  test('B16: watchForStop avoids tick-0 heartbeat/poll and skips _isActive when noteActivity() is called', async () => {
    let activeCalls = 0
    let heartbeatCalls = 0
    const ctx = {
      runQuery: async (ref: Reference) => {
        if (getFunctionName(ref) === 'streams:_isActive') {
          activeCalls++
          return true
        }
        throw new Error(`Unexpected query ${getFunctionName(ref)}`)
      },
      runMutation: async (ref: Reference) => {
        if (getFunctionName(ref) === 'streams:_heartbeat') {
          heartbeatCalls++
          return
        }
        throw new Error(`Unexpected mutation ${getFunctionName(ref)}`)
      },
    } as unknown as ActionCtx

    const controller = new AbortController()
    const watcher = watchForStop(
      ctx,
      { streamId: 'stream' as Id<'streams'>, generation: 1 },
      controller,
    )
    try {
      // No immediate tick-0 RPCs
      await Bun.sleep(40)
      expect(activeCalls).toBe(0)
      expect(heartbeatCalls).toBe(0)

      // Calling noteActivity() before poll interval suppresses redundant _isActive
      await Bun.sleep(Math.floor(STOP_POLL_INTERVAL_MS / 2))
      watcher.noteActivity()
      await Bun.sleep(Math.floor(STOP_POLL_INTERVAL_MS / 2) + 40)
      expect(activeCalls).toBe(0)
      expect(heartbeatCalls).toBe(0)
    } finally {
      watcher.dispose()
    }
  })

  test.each([false, true])('B16: settles each step in one RPC (truncated=%p)', async (truncated) => {
    const { db, rows, ctx } = skillsDatabase()
    rows('sessions').push({ _id: 'session', ownerId: 'owner' })
    rows('sessionMembers').push({
      _id: 'member-1',
      sessionId: 'session',
      userId: 'owner',
    })
    rows('userSessions').push({
      _id: 'us-1',
      sessionId: 'session',
      userId: 'owner',
    })
    rows('streams').push({
      _id: 'stream',
      generation: 1,
      sessionId: 'session',
      agentId: 'agent',
      invokedBy: 'owner',
      command: { kind: 'invoke' },
      state: {
        phase: 'streaming',
        processingMessageId: 'reply',
        processingContentId: 'reply-content',
      },
      suppressFollowUp: true,
    })
    rows('messages').push({
      _id: 'reply',
      _creationTime: 1,
      sessionId: 'session',
      sender: { type: 'agent', id: 'agent' },
      role: 'assistant',
      status: 'processing',
      selectedVersion: 1,
    })
    rows('messageContents').push({
      _id: 'reply-content',
      messageId: 'reply',
      version: 1,
      segmentIndex: 0,
      parts: [{ type: 'text', text: 'Done!' }],
    })

    const calls: string[] = []
    const action = {
      storage: { store: async () => 'log-blob' as Id<'_storage'> },
      runQuery: async (ref: Reference) => {
        calls.push(`query:${getFunctionName(ref)}`)
        throw new Error(`Unexpected query ${getFunctionName(ref)}`)
      },
      runMutation: async (ref: Reference, args: never) => {
        const name = getFunctionName(ref)
        calls.push(`mutation:${name}`)
        if (name === 'streams:_finishStep') {
          return _finishStep(ctx as unknown as MutationCtx, args)
        }
        throw new Error(`Unexpected mutation ${name}`)
      },
    } as unknown as ActionCtx

    const execution = { streamId: 'stream' as Id<'streams'>, generation: 1 }
    const setup = {
      stream: await db.get('stream'),
      planMode: false,
      requestLog: { request: { messages: [] }, response: { ok: true } },
      hasChangeSet: () => false,
    } as unknown as PreparedStreamStep

    const stepResult = {
      shouldContinue: true,
      awaitingApproval: false,
      awaitingQuestions: false,
      awaitingTasks: false,
      awaitingYield: false,
      awaitingSleep: false,
      hasOutput: { value: true, duration: 10, toolErrors: [], warnings: [] },
      usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 },
      titleText: undefined,
    }

    // Step 1: continuation settles in 1 single mutation (0 queries)
    expect(
      await finishProviderStep(action, execution, { kind: 'invoke' }, setup, stepResult),
    ).toBe(true)
    expect(calls).toEqual(['mutation:streams:_finishStep'])

    // Both final outcomes keep the log and the last request's usage.
    calls.length = 0
    expect(
      await finishProviderStep(
        action,
        execution,
        { kind: 'invoke' },
        setup,
        { ...stepResult, shouldContinue: false, ...(truncated && { truncated }) },
      ),
    ).toBe(false)
    expect(calls).toEqual(['mutation:streams:_finishStep'])
    expect(await db.get('stream')).toBeNull()
    const reply = await db.get('reply')
    expect(reply).toMatchObject({ status: 'done' })
    if (truncated) {
      expect(reply?.metadata).toMatchObject({ error: expect.stringContaining('token limit') })
    } else {
      expect(reply?.metadata).toMatchObject({ error: undefined })
    }
    expect(rows('sessionState')[0]).toMatchObject({
      log: 'log-blob',
      usage: { totalTokens: 30 },
    })
  })
})
