/// <reference types="bun-types" />
import type { Id } from '@cv/convex/_generated/dataModel'
import type { ActionCtx } from '@cv/convex/_generated/server'
import { refreshStaleCatalogs } from '@cv/convex/model/mcp/catalogs/actions'
import { planRecall, recallForReply, startSpeculativeRecall } from '@cv/convex/model/memory/recall'
import { resolvePersonalWorkspace } from '@cv/convex/model/skills/runtime'
import { buildProviderHistory } from '@cv/convex/model/stream/history'
import type { StreamContext } from '@cv/convex/model/stream/types'
import { observeLinkedToolkits } from '@cv/convex/model/toolkits/actions'
import { memoryModels } from '@cv/core/memory-model'
import { mcpServerSelection } from '@cv/core/types/mcp-catalog'
import { inspectToolkit } from '@cv/sidecar/toolkits/manifest'
import { describe, expect, spyOn, test } from 'bun:test'
import { getFunctionName } from 'convex/server'
import { mkdir, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { skillRequests } from '~/tests/helpers/skill-requests'
import { createTempDirectory } from '~/tests/helpers/temp-directory'

function trackCalls(
  f: ReturnType<typeof skillRequests>,
  onFetch?: (
    pathname: string,
    init?: RequestInit,
  ) => Response | Promise<Response> | undefined,
) {
  const queries: string[] = []
  const mutations: string[] = []
  const sidecarPaths: string[] = []
  const originalQuery = f.action.runQuery
  const originalMutation = f.action.runMutation
  const originalFetch = globalThis.fetch

  f.action.runQuery = async (ref, args) => {
    queries.push(getFunctionName(ref))
    return originalQuery(ref, args)
  }
  f.action.runMutation = async (ref, args) => {
    mutations.push(getFunctionName(ref))
    return originalMutation(ref, args)
  }
  const fetchSpy = spyOn(globalThis, 'fetch').mockImplementation((async (
    url,
    init,
  ) => {
    const pathname = new URL(String(url)).pathname
    sidecarPaths.push(pathname)
    return (await onFetch?.(pathname, init)) ?? originalFetch(url, init)
  }) as typeof fetch)

  return {
    queries,
    mutations,
    sidecarPaths,
    reset() {
      queries.length = 0
      mutations.length = 0
      sidecarPaths.length = 0
    },
    restore() {
      fetchSpy.mockRestore()
    },
  }
}

describe('B7/B8/B9 stream setup optimizations', () => {
  test('B7 + B8: warm turns skip unchanged context mutations, _servers, _activeRuntimes, /agent-files/home, and toolkit queries', async () => {
    const root = await createTempDirectory('b7-b8-warm-')
    const homeDir = path.join(root, 'home')
    const toolkitRoot = path.join(root, 'toolkit')
    await mkdir(homeDir, { recursive: true })
    await mkdir(path.join(toolkitRoot, '.agents', 'skills', 'guide'), {
      recursive: true,
    })
    await writeFile(
      path.join(toolkitRoot, '.agents', 'toolkit.json'),
      JSON.stringify({ name: 'Guide', version: '1.0.0' }),
    )
    await writeFile(
      path.join(toolkitRoot, '.agents', 'skills', 'guide', 'SKILL.md'),
      '---\nname: guide\ndescription: Project guide\n---\nGuide body\n',
    )

    const inspected = await inspectToolkit(toolkitRoot)
    const f = skillRequests(root)
    const serverId = await f.db.insert('mcpServers', {
      ownerId: f.agent.ownerId,
      key: 'srv_demo',
      label: 'Demo Server',
      transport: 'http',
      url: 'https://mcp.example.test',
      enabled: true,
      brokerEnabled: true,
      revision: 1,
      catalogCount: 1,
      tools: [{ name: 'ping', enabled: true }],
    })
    await f.db.patch(f.agent._id, {
      home: { path: homeDir, revision: 1, originAgentId: f.agent._id },
      tools: [
        'read_file',
        'skills',
        'mcp_access',
        mcpServerSelection({ id: 'srv_demo' }),
      ],
    })
    const toolkitId = await f.db.insert('toolkits', {
      ownerId: f.agent.ownerId,
      name: 'Guide',
      root: toolkitRoot,
      status: 'ready',
      revision: inspected.revision,
      skillsEnabled: true,
      disabledSkills: [],
      manifest: JSON.stringify(inspected.manifest),
    })
    await f.db.patch(f.agent._id, { toolkitIds: [toolkitId] })

    const calls = trackCalls(f)

    try {
      // Cold turn 1: assigns MCP server name and writes initial context notes.
      await f.nextTurn('First turn')
      expect(calls.mutations).toContain('mcpBroker:_servers')
      expect(calls.mutations).toContain('streams:_prepareWorkspaceContext')
      expect(calls.mutations).toContain('streams:_prepareMcpContext')
      expect(calls.queries).not.toContain('mcpCatalogs:_activeRuntimes')
      expect(calls.queries).not.toContain('toolkits:_execution')
      expect(calls.queries).not.toContain('toolkits:_available')
      // Single /agent-files/status call, never /agent-files/home, and not duplicated in prepareWorkspace.
      expect(calls.sidecarPaths.filter((p) => p === '/agent-files/status')).toHaveLength(
        1,
      )
      expect(calls.sidecarPaths).not.toContain('/agent-files/home')

      // Warm turn 2: all context fingerprints match -> 0 context mutations and 0 _servers mutation.
      calls.reset()
      await f.nextTurn('Second turn')
      expect(calls.queries).toContain('mcpBroker:_context')
      expect(calls.queries).not.toContain('mcpCatalogs:_activeRuntimes')
      expect(calls.queries).not.toContain('toolkits:_execution')
      expect(calls.queries).not.toContain('toolkits:_available')
      expect(calls.mutations).not.toContain('mcpBroker:_servers')
      expect(calls.mutations).not.toContain('streams:_prepareMcpContext')
      expect(calls.mutations).not.toContain('streams:_prepareWorkspaceContext')
      expect(calls.mutations).not.toContain('streams:_prepareSkillContext')
      expect(calls.sidecarPaths.filter((p) => p === '/agent-files/status')).toHaveLength(
        1,
      )
      expect(calls.sidecarPaths).not.toContain('/agent-files/home')

      // When workspace label changes, fingerprint mismatch triggers _prepareWorkspaceContext again.
      calls.reset()
      f.folder.name = 'Renamed Workspace'
      f.folder.sources[0]!.label = 'Renamed Workspace'
      f.folder.revision = 2
      await f.nextTurn('Third turn after rename')
      expect(calls.mutations).toContain('streams:_prepareWorkspaceContext')
      expect(calls.mutations).not.toContain('streams:_prepareMcpContext')
      expect(serverId).toBeTruthy()
    } finally {
      calls.restore()
      f.restore()
      await rm(root, { force: true, recursive: true })
    }
  })

  test('B7: refreshStaleCatalogs probes multiple runtimes concurrently and reuses preloaded runtimes', async () => {
    const secret = process.env.SIDECAR_SECRET
    process.env.SIDECAR_SECRET = 'test-secret'
    let inFlight = 0
    let peakInFlight = 0
    let releaseFirst: (() => void) | undefined
    const bothStarted = new Promise<void>((resolve) => {
      releaseFirst = resolve
    })
    const queryCalls: string[] = []
    const mutationCalls: string[] = []

    const fetchSpy = spyOn(globalThis, 'fetch').mockImplementation((async () => {
      inFlight++
      peakInFlight = Math.max(peakInFlight, inFlight)
      if (inFlight === 2) releaseFirst?.()
      await bothStarted
      inFlight--
      return Response.json({ catalogStale: true })
    }) as unknown as typeof fetch)

    const ctx = {
      runQuery: async (ref: Parameters<typeof getFunctionName>[0]) => {
        queryCalls.push(getFunctionName(ref))
        return []
      },
      runMutation: async (ref: Parameters<typeof getFunctionName>[0]) => {
        mutationCalls.push(getFunctionName(ref))
        return null
      },
    } as unknown as ActionCtx

    try {
      await refreshStaleCatalogs(
        ctx,
        { streamId: 'stream_1' as Id<'streams'>, generation: 1 },
        ['srv_1', 'srv_2'],
        [
          {
            scope: {
              key: 'k1',
              ownerId: 'u',
              sessionId: 's',
              agentId: 'a',
              serverId: 'srv_1',
              revision: '1',
            },
            serverId: 'srv_1',
          },
          {
            scope: {
              key: 'k2',
              ownerId: 'u',
              sessionId: 's',
              agentId: 'a',
              serverId: 'srv_2',
              revision: '1',
            },
            serverId: 'srv_2',
          },
        ],
      )
      expect(peakInFlight).toBe(2)
      expect(queryCalls).toEqual([])
      expect(mutationCalls).toEqual([
        'mcpCatalogs:_beginActive',
        'mcpCatalogs:_beginActive',
      ])
    } finally {
      fetchSpy.mockRestore()
      if (secret === undefined) delete process.env.SIDECAR_SECRET
      else process.env.SIDECAR_SECRET = secret
    }
  })

  test('B8: resolvePersonalWorkspace skips /agent-files/home when status returns canonical path, and observeLinkedToolkits runs concurrently', async () => {
    const secret = process.env.SIDECAR_SECRET
    process.env.SIDECAR_SECRET = 'test-secret'
    const paths: string[] = []
    let inFlight = 0
    let peakInFlight = 0
    let release!: () => void
    const barrier = new Promise<void>((resolve) => {
      release = resolve
    })

    const fetchSpy = spyOn(globalThis, 'fetch').mockImplementation((async (
      url: Parameters<typeof fetch>[0],
    ) => {
      const pathname = new URL(String(url)).pathname
      paths.push(pathname)
      if (pathname === '/agent-files/status') {
        return Response.json({ exists: true, path: '/canonical/home' })
      }
      if (pathname === '/toolkits/inspect') {
        inFlight++
        peakInFlight = Math.max(peakInFlight, inFlight)
        if (inFlight === 2) release()
        await barrier
        inFlight--
        return Response.json({
          root: '/tk',
          revision: 'rev-1',
          manifest: { name: 'TK', version: '1.0.0' },
          connections: [],
        })
      }
      throw new Error(`Unexpected fetch ${pathname}`)
    }) as unknown as typeof fetch)

    const queryCalls: string[] = []
    const ctx = {
      runQuery: async (ref: Parameters<typeof getFunctionName>[0]) => {
        queryCalls.push(getFunctionName(ref))
        return []
      },
      runMutation: async () => null,
    } as unknown as ActionCtx

    try {
      const workspace = await resolvePersonalWorkspace(
        {
          _id: 'agent_1' as Id<'agents'>,
          ownerId: 'user_1' as Id<'users'>,
          homeId: 'home_1' as Id<'agentHomes'>,
          home: {
            _id: 'home_1' as Id<'agentHomes'>,
            _creationTime: 0,
            ownerId: 'user_1' as Id<'users'>,
            managed: false,
            path: '/raw/home',
            originAgentId: 'agent_1' as Id<'agents'>,
            revision: 3,
          },
        },
        { workspaceId: 'ws', path: '/project', label: 'Project' },
      )
      expect(workspace?.agentHome?.path).toBe('/canonical/home')
      expect(paths).toEqual(['/agent-files/status'])

      const invalidated = await observeLinkedToolkits(
        ctx,
        { streamId: 'stream_1' as Id<'streams'>, generation: 1 },
        [
          { _id: 'tk_1' as Id<'toolkits'>, root: '/tk1', revision: 'rev-1' } as never,
          { _id: 'tk_2' as Id<'toolkits'>, root: '/tk2', revision: 'rev-1' } as never,
        ],
      )
      expect(invalidated).toEqual([])
      expect(peakInFlight).toBe(2)
      expect(queryCalls).toEqual([])
    } finally {
      fetchSpy.mockRestore()
      if (secret === undefined) delete process.env.SIDECAR_SECRET
      else process.env.SIDECAR_SECRET = secret
    }
  })

  test('B9: speculative memory recall uses preloaded searchIndex and overlaps step setup without redundant searches', async () => {
    const secret = process.env.SIDECAR_SECRET
    process.env.SIDECAR_SECRET = 'test-secret'
    const model = Object.keys(memoryModels)[0] as keyof typeof memoryModels
    const index = {
      model,
      modelRevision: memoryModels[model].revision,
      generation: 'gen-1',
    }
    const queryCalls: string[] = []
    const embedCalls: string[] = []
    const savedRecalls: unknown[] = []
    const memoryId = 'mem_1' as Id<'agentMemories'>

    const fetchSpy = spyOn(globalThis, 'fetch').mockImplementation((async (
      url: Parameters<typeof fetch>[0],
      init?: Parameters<typeof fetch>[1],
    ) => {
      const pathname = new URL(String(url)).pathname
      if (pathname === '/embeddings') {
        const body = JSON.parse(String(init?.body)) as { text: string }
        embedCalls.push(body.text)
        return Response.json([1, 0, 0])
      }
      throw new Error(`Unexpected fetch ${pathname}`)
    }) as unknown as typeof fetch)

    const ctx = {
      runQuery: async (ref: Parameters<typeof getFunctionName>[0]) => {
        const name = getFunctionName(ref)
        queryCalls.push(name)
        if (name === 'memories:_candidates') {
          return [{ id: memoryId, revision: 1, text: 'Prefers concise diffs.' }]
        }
        throw new Error(`Unexpected query ${name}`)
      },
      runMutation: async (ref: Parameters<typeof getFunctionName>[0], args: unknown) => {
        const name = getFunctionName(ref)
        if (name === 'memories:_saveRecall') {
          const recalled = (args as { recalled: unknown[] }).recalled
          savedRecalls.push(recalled)
          return recalled
        }
        throw new Error(`Unexpected mutation ${name}`)
      },
      vectorSearch: async () => [{ _id: 'vec_1', _score: 0.99 }],
    } as unknown as ActionCtx

    const data = {
      memoryReady: true,
      memorySearchIndex: index,
      recallQuery: 'How should I format diffs?',
      agent: { _id: 'agent_1' as Id<'agents'>, memoriesEnabled: true },
      output: { _id: 'reply_1' as Id<'messages'>, metadata: {} },
      stream: {
        _id: 'stream_1' as Id<'streams'>,
        generation: 1,
        command: { kind: 'invoke' as const },
        state: {
          phase: 'streaming' as const,
          processingMessageId: 'reply_1' as Id<'messages'>,
        },
      },
    } as unknown as StreamContext

    try {
      const prefetched = startSpeculativeRecall(ctx, data)
      expect(prefetched?.query).toBe('How should I format diffs?')

      const plan = planRecall(data, [
        {
          _id: 'user_1' as Id<'messages'>,
          role: 'user',
          sender: { type: 'user', id: 'user_1' as Id<'users'> },
          parts: [{ type: 'text', text: 'How should I format diffs?' }],
        } as never,
      ])!
      expect(plan.query).toBe('How should I format diffs?')

      const note = await recallForReply(
        ctx,
        { streamId: data.stream._id, generation: 1 },
        data.agent._id,
        plan,
        new Set(),
        undefined,
        data.memorySearchIndex,
        prefetched,
      )
      expect(note?.content).toContain('Prefers concise diffs.')
      // Used preloaded index (0 _searchIndex queries) and single embedding call (reused prefetch).
      expect(queryCalls).not.toContain('memories:_searchIndex')
      expect(embedCalls).toEqual(['How should I format diffs?'])
      expect(savedRecalls).toHaveLength(1)
    } finally {
      fetchSpy.mockRestore()
      if (secret === undefined) delete process.env.SIDECAR_SECRET
      else process.env.SIDECAR_SECRET = secret
    }
  })

  test('B9: buildProviderHistory resolves offloaded outputs in parallel across messages', async () => {
    let inFlight = 0
    let peakInFlight = 0
    let release!: () => void
    const barrier = new Promise<void>((resolve) => {
      release = resolve
    })

    const ctx = {
      runQuery: async () => [],
      storage: {
        get: async (id: string) => {
          inFlight++
          peakInFlight = Math.max(peakInFlight, inFlight)
          if (inFlight === 2) release()
          await barrier
          inFlight--
          return new Blob([JSON.stringify(`output-${id}`)])
        },
      },
    } as unknown as ActionCtx

    const data = {
      agent: { _id: 'agent_1' as Id<'agents'>, name: 'Agent', tools: ['read_file'] },
      invoker: { role: 'admin' },
      session: { _id: 'session_1' as Id<'sessions'> },
      sessionCache: null,
      stream: {
        _id: 'stream_1' as Id<'streams'>,
        sessionId: 'session_1' as Id<'sessions'>,
        generation: 1,
        command: { kind: 'invoke' as const },
        state: {
          phase: 'streaming' as const,
          processingMessageId: 'reply_3' as Id<'messages'>,
        },
      },
      output: { _id: 'reply_3' as Id<'messages'>, parts: [] },
    } as unknown as StreamContext

    const historyRows = [
      {
        _id: 'm1' as Id<'messages'>,
        role: 'assistant',
        sender: { type: 'agent', id: 'agent_1' },
        parts: [
          {
            type: 'tool-read_file',
            toolCallId: 'c1',
            state: 'output-available',
            input: { path: 'a.ts' },
            outputRef: 'ref_1' as Id<'_storage'>,
          },
        ],
      },
      {
        _id: 'm2' as Id<'messages'>,
        role: 'assistant',
        sender: { type: 'agent', id: 'agent_1' },
        parts: [
          {
            type: 'tool-read_file',
            toolCallId: 'c2',
            state: 'output-available',
            input: { path: 'b.ts' },
            outputRef: 'ref_2' as Id<'_storage'>,
          },
        ],
      },
    ] as never

    const messages = await buildProviderHistory(ctx, data, [], {
      historyRows,
      toolNames: ['read_file'],
    })

    expect(peakInFlight).toBe(2)
    expect(JSON.stringify(messages)).toContain('output-ref_1')
    expect(JSON.stringify(messages)).toContain('output-ref_2')
  })
})
