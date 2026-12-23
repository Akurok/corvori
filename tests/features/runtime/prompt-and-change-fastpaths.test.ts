/// <reference types="bun-types" />
import { prepare } from '@cv/convex/model/stream/engineSetup'
import type { ChangesTracker } from '@cv/convex/model/stream/engineTools'
import { describe, expect, spyOn, test } from 'bun:test'
import { getFunctionName } from 'convex/server'
import { rm } from 'node:fs/promises'
import { skillRequests } from '~/tests/helpers/skill-requests'
import { createTempDirectory } from '~/tests/helpers/temp-directory'

function trackCalls(
  f: ReturnType<typeof skillRequests>,
  onFetch?: (pathname: string) => Response | undefined,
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
    return onFetch?.(pathname) ?? originalFetch(url, init)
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

describe('prompt evaluation and lazy change-set fast-paths', () => {
  test('skips sidecar eval on cold static prompts, skips prompt queries on warm turns, and skips _reserve on static compact', async () => {
    const root = await createTempDirectory('prompt-fastpaths-')
    const f = skillRequests(root)
    const calls = trackCalls(f)
    try {
      // Cold turn with static system prompt: 0 sidecar eval calls, 0 _input/_pin/_stage/_finish.
      const first = (await f.nextTurn('Explain how this works'))!
      expect(first.systemPrompt).toBe('Frozen instructions')
      expect(calls.mutations).toContain('promptEvaluations:_reserve')
      expect(calls.mutations).not.toContain('promptEvaluations:_pin')
      expect(calls.mutations).not.toContain('promptEvaluations:_stage')
      expect(calls.mutations).not.toContain('promptEvaluations:_finish')
      expect(calls.queries).not.toContain('promptEvaluations:_input')
      expect(calls.sidecarPaths.some((p) => p.startsWith('/eval/'))).toBe(false)
      // Read-only turn also avoids eager checkpoint setup.
      expect(calls.mutations).not.toContain('chat:_prepareChanges')
      expect(calls.sidecarPaths).not.toContain('/checkpoints/begin')
      expect(first.hasChangeSet?.()).toBe(false)

      // Warm turn: prompt items come directly from _getContext (0 prompt evaluation RPCs).
      calls.reset()
      const second = (await f.nextTurn('Follow up question'))!
      expect(second.systemPrompt).toBe('Frozen instructions')
      expect(calls.queries).not.toContain('promptEvaluations:_result')
      expect(calls.queries).not.toContain('streams:_isActive')
      expect(calls.mutations).not.toContain('promptEvaluations:_reserve')

      // Static compact operation skips promptEvaluations:_reserve completely.
      calls.reset()
      await f.db.patch(f.execution.streamId, {
        command: { kind: 'compact', instructions: 'Summarize briefly' },
      })
      const compact = (await prepare(f.action, f.execution))!
      expect(compact.systemPrompt).toBe('Frozen instructions')
      expect(calls.mutations).not.toContain('promptEvaluations:_reserve')
      expect(calls.sidecarPaths.some((p) => p.startsWith('/eval/'))).toBe(false)
    } finally {
      calls.restore()
      f.restore()
      await rm(root, { force: true, recursive: true })
    }
  })

  test('batches dynamic prompt item staging into _finish and still captures changes when write tools are enabled', async () => {
    const root = await createTempDirectory('prompt-dynamic-batch-')
    const f = skillRequests(root)
    f.rows('prompts')[0]!.item = {
      id: 'system',
      name: 'System',
      role: 'system',
      enabled: true,
      visible: false,
      content: 'Hello {{user}}',
    }
    const calls = trackCalls(f, (pathname) => {
      if (pathname === '/eval/operations/instance') {
        return Response.json({ bootId: 'boot-1' })
      }
      if (pathname === '/eval/operations/start') {
        return Response.json({
          state: 'complete',
          result: { texts: ['Hello Admin'] },
        })
      }
      if (pathname === '/eval/operations/acknowledge') {
        return Response.json({ ok: true })
      }
      return undefined
    })

    try {
      const prepared = (await f.nextTurn('Run dynamic prompt'))!
      expect(prepared.systemPrompt).toBe('Hello Admin')
      // Batched into _finish instead of calling _stage per item.
      expect(calls.mutations).not.toContain('promptEvaluations:_stage')
      expect(calls.mutations).toContain('promptEvaluations:_finish')
      // Dynamic prompt with admin + write_file still captures changes before eval.
      expect(calls.mutations).toContain('chat:_prepareChanges')
      expect(prepared.hasChangeSet?.()).toBe(true)
    } finally {
      calls.restore()
      f.restore()
      await rm(root, { force: true, recursive: true })
    }
  })

  test('defers prepareChanges until first mutation and coalesces across parallel calls and steps', async () => {
    const root = await createTempDirectory('lazy-changes-')
    const f = skillRequests(root)
    const calls = trackCalls(f)
    try {
      await f.nextTurn('Start turn')
      calls.reset()

      const tracker: ChangesTracker = {}
      const step1 = (await prepare(
        f.action,
        f.execution,
        undefined,
        undefined,
        undefined,
        tracker,
      ))!
      expect(calls.mutations).not.toContain('chat:_prepareChanges')
      expect(calls.sidecarPaths).not.toContain('/checkpoints/begin')
      expect(step1.hasChangeSet?.()).toBe(false)

      // Parallel calls share one _prepareChanges + /checkpoints/begin.
      const results = await Promise.all([
        step1.ensureChangesPrepared?.(),
        step1.ensureChangesPrepared?.(),
      ])
      expect(results).toEqual([true, true])
      expect(
        calls.mutations.filter((name) => name === 'chat:_prepareChanges'),
      ).toHaveLength(1)
      expect(
        calls.sidecarPaths.filter((p) => p === '/checkpoints/begin'),
      ).toHaveLength(1)
      expect(step1.hasChangeSet?.()).toBe(true)

      // Subsequent step in the same action reuses the prepared change-set.
      calls.reset()
      const step2 = (await prepare(
        f.action,
        f.execution,
        undefined,
        undefined,
        undefined,
        tracker,
      ))!
      expect(await step2.ensureChangesPrepared?.()).toBe(true)
      expect(calls.mutations).not.toContain('chat:_prepareChanges')
      expect(calls.sidecarPaths).not.toContain('/checkpoints/begin')
      expect(step2.hasChangeSet?.()).toBe(true)
    } finally {
      calls.restore()
      f.restore()
      await rm(root, { force: true, recursive: true })
    }
  })
})
