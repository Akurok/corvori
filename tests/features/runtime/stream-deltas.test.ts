import type { Id } from '@cv/convex/_generated/dataModel'
import type { AuthQueryCtx } from '@cv/convex/functions'
import { processingMessageSegments } from '@cv/convex/model/chat/queries'
import { getProcessingSegmentRow, listSelectedSegments, patchSegmentParts } from '@cv/convex/model/messageContents'
import { applyStreamDeltas, computeStreamDelta, snapshotSyncedParts, STREAM_DELTA_COMPACT_THRESHOLD } from '@cv/convex/model/stream/deltas'
import { consumeProviderStep } from '@cv/convex/model/stream/engineStep'
import { _appendDelta, _patchMessage } from '@cv/convex/model/stream/lifecycleProgress'
import { _complete, _finalizeStopped } from '@cv/convex/model/stream/lifecycleTerminal'
import { stopExecution } from '@cv/convex/model/stream/stop'
import { MockLanguageModelV4 } from 'ai/test'
import { describe, expect, test } from 'bun:test'
import { getFunctionName } from 'convex/server'
import { lifecycleDatabase } from '~/tests/helpers/lifecycle-db'

type Step = Parameters<typeof consumeProviderStep>
type MutationCtx = Parameters<typeof _appendDelta>[0]

const execution = {
  streamId: 'stream_1' as Id<'streams'>,
  generation: 1,
}

type Row = Record<string, unknown> & { _id: string }

function makeStreamingFixture(overrides?: {
  command?: Record<string, unknown>
  initialParts?: unknown[]
  versionCount?: number
  selectedVersion?: number
  extraContents?: Row[]
}) {
  const db = lifecycleDatabase({
    sessions: [
      {
        _id: 'session_1',
        ownerId: 'user_1',
        title: 'Delta Test',
      },
    ],
    sessionMembers: [
      {
        _id: 'member_1',
        sessionId: 'session_1',
        userId: 'user_1',
        role: 'owner',
      },
    ],
    userSessions: [
      {
        _id: 'us_1',
        sessionId: 'session_1',
        userId: 'user_1',
        role: 'owner',
        hidden: false,
      },
    ],
    streams: [
      {
        _id: 'stream_1',
        sessionId: 'session_1',
        agentId: 'agent_1',
        invokedBy: 'user_1',
        generation: 1,
        attempt: 0,
        leaseExpiresAt: Date.now() + 5 * 60 * 1000,
        suppressFollowUp: true,
        command: overrides?.command ?? { kind: 'invoke' },
        state: {
          phase: 'streaming',
          processingMessageId: 'message_1',
          processingContentId: 'content_1',
        },
      },
    ],
    messages: [
      {
        _id: 'message_1',
        _creationTime: 100,
        sessionId: 'session_1',
        sender: { type: 'agent', id: 'agent_1' },
        role: 'assistant',
        status: 'processing',
        selectedVersion: overrides?.selectedVersion ?? 1,
        versionCount: overrides?.versionCount ?? 1,
        activeSegmentIndex: 0,
        contextEligible: (overrides?.initialParts?.length ?? 0) > 0,
      },
    ],
    messageContents: [
      ...(overrides?.extraContents ?? []),
      {
        _id: 'content_1',
        messageId: 'message_1',
        sessionId: 'session_1',
        version: overrides?.selectedVersion ?? 1,
        segmentIndex: 0,
        parts: overrides?.initialParts ?? [],
      },
    ],
  })

  const contentPatches: Record<string, unknown>[] = []
  const rawCtx = db.ctx as unknown as Record<string, unknown> & {
    db: { patch: (id: string, patch: Record<string, unknown>) => Promise<void> }
  }
  const origPatch = rawCtx.db.patch
  rawCtx.db.patch = async (id: string, patch: Record<string, unknown>) => {
    if (id === 'content_1') contentPatches.push(patch)
    return origPatch(id, patch)
  }

  return {
    db,
    ctx: rawCtx as unknown as MutationCtx,
    authCtx: {
      ...rawCtx,
      userId: 'user_1' as Id<'users'>,
    } as unknown as AuthQueryCtx,
    contentPatches,
  }
}

describe('stream deltas', () => {
  test('computes append-only deltas across reasoning and text while falling back on structural changes', () => {
    const initial: unknown[] = [
      { type: 'step-start' },
      { type: 'reasoning', text: 'Plan', state: 'streaming', duration: 10 },
    ]
    const synced = snapshotSyncedParts(initial)

    // Mutate the original object in-place to mimic AI SDK streaming updates
    ;(initial[1] as { text: string; state: string; duration: number }).text =
      'Plan carefully'
    ;(initial[1] as { state: string }).state = 'done'
    ;(initial[1] as { duration: number }).duration = 120
    const next = [
      ...initial,
      { type: 'text', text: 'Answer', state: 'streaming' },
    ]

    const ops = computeStreamDelta(synced, next)
    expect(ops).toEqual([
      {
        kind: 'append_reasoning',
        partIndex: 1,
        delta: ' carefully',
        state: 'done',
        duration: 120,
      },
      {
        kind: 'push_part',
        part: { type: 'text', text: 'Answer', state: 'streaming' },
      },
    ])
    expect(applyStreamDeltas(synced, [{ ops: ops! }])).toEqual(next)

    // Tool parts, non-prefix rewrites, and extra metadata trigger full-patch fallback
    expect(
      computeStreamDelta(next, [
        ...next,
        { type: 'tool-shell', toolCallId: 'c1', state: 'input-streaming' },
      ]),
    ).toBeNull()
    expect(
      computeStreamDelta(next, [
        next[0],
        next[1],
        { type: 'text', text: 'Rewritten', state: 'streaming' },
      ]),
    ).toBeNull()
    expect(
      computeStreamDelta(next, [
        next[0],
        next[1],
        {
          type: 'text',
          text: 'Answer',
          state: 'streaming',
          evaluationPending: true,
        },
      ]),
    ).toBeNull()
  })

  test('appends deltas without patching messageContents, folds on read, and compacts at threshold', async () => {
    const { db, ctx, authCtx, contentPatches } = makeStreamingFixture()

    expect(
      await _appendDelta(ctx, {
        ...execution,
        baseLength: 0,
        ops: [
          { kind: 'push_part', part: { type: 'step-start' } },
          {
            kind: 'push_part',
            part: { type: 'text', text: 'chunk-0', state: 'streaming' },
          },
        ],
      }),
    ).toBe('applied')

    // First push marks message contextEligible without patching messageContents
    expect(db.rows('messages')[0].contextEligible).toBe(true)
    expect(contentPatches).toHaveLength(0)
    expect(db.rows('streamDeltas')).toHaveLength(1)

    for (let index = 1; index < STREAM_DELTA_COMPACT_THRESHOLD - 1; index++) {
      expect(
        await _appendDelta(ctx, {
          ...execution,
          baseLength: 2,
          ops: [{ kind: 'append_text', partIndex: 1, delta: `-${index}` }],
        }),
      ).toBe('applied')
    }

    // Still zero patches to messageContents; live query & segment readers fold all pending deltas
    expect(contentPatches).toHaveLength(0)
    expect(db.rows('streamDeltas')).toHaveLength(
      STREAM_DELTA_COMPACT_THRESHOLD - 1,
    )

    const live = await processingMessageSegments(authCtx, {
      sessionId: 'session_1' as Id<'sessions'>,
    })
    const expectedBeforeCompact = Array.from(
      { length: STREAM_DELTA_COMPACT_THRESHOLD - 1 },
      (_, i) => (i === 0 ? 'chunk-0' : `-${i}`),
    ).join('')
    expect(live).toHaveLength(1)
    expect(live[0].segment.parts).toEqual([
      { type: 'step-start' },
      { type: 'text', text: expectedBeforeCompact, state: 'streaming' },
    ])

    const selected = await listSelectedSegments(
      ctx,
      db.rows('messages')[0] as never,
    )
    expect(selected[0].parts).toEqual(live[0].segment.parts)

    // Hitting the threshold compacts atomically into messageContents and clears streamDeltas
    expect(
      await _appendDelta(ctx, {
        ...execution,
        baseLength: 2,
        ops: [{ kind: 'append_text', partIndex: 1, delta: '-compact' }],
      }),
    ).toBe('applied')

    expect(contentPatches).toHaveLength(1)
    expect(db.rows('streamDeltas')).toHaveLength(0)
    expect(db.rows('messageContents')[0].parts).toEqual([
      { type: 'step-start' },
      {
        type: 'text',
        text: `${expectedBeforeCompact}-compact`,
        state: 'streaming',
      },
    ])

    // Subsequent deltas continue cleanly from the compacted base
    expect(
      await _appendDelta(ctx, {
        ...execution,
        baseLength: 2,
        ops: [{ kind: 'append_text', partIndex: 1, delta: '-after' }],
      }),
    ).toBe('applied')
    expect(db.rows('streamDeltas')).toHaveLength(1)
    const row = await getProcessingSegmentRow(
      ctx,
      db.rows('streams')[0] as never,
    )
    expect(row?.parts).toEqual([
      { type: 'step-start' },
      {
        type: 'text',
        text: `${expectedBeforeCompact}-compact-after`,
        state: 'streaming',
      },
    ])
  })

  test('stop preserves all committed deltas, rejects late deltas without ghosting, and seals atomically', async () => {
    const { db, ctx, authCtx } = makeStreamingFixture()

    await _appendDelta(ctx, {
      ...execution,
      baseLength: 0,
      ops: [
        { kind: 'push_part', part: { type: 'step-start' } },
        {
          kind: 'push_part',
          part: { type: 'text', text: 'Hello', state: 'streaming' },
        },
      ],
    })
    await _appendDelta(ctx, {
      ...execution,
      baseLength: 2,
      ops: [{ kind: 'append_text', partIndex: 1, delta: ' world' }],
    })

    // User hits Stop
    await stopExecution(ctx, db.rows('streams')[0] as never)

    // Any late in-flight delta write is rejected and cannot add ghost bytes
    const late = await _appendDelta(ctx, {
      ...execution,
      baseLength: 2,
      ops: [{ kind: 'append_text', partIndex: 1, delta: ' GHOST' }],
    })
    expect(late).toBe('rejected')
    expect(db.rows('streamDeltas')).toHaveLength(2)

    // Between stopExecution and _finalizeStopped, live query still reflects exact committed state
    const beforeFinalize = await processingMessageSegments(authCtx, {
      sessionId: 'session_1' as Id<'sessions'>,
    })
    expect(beforeFinalize[0].segment.parts).toEqual([
      { type: 'step-start' },
      { type: 'text', text: 'Hello world', state: 'streaming' },
    ])

    // _finalizeStopped folds deltas into messageContents, marks done, and deletes all deltas
    await _finalizeStopped(ctx, { streamId: execution.streamId })

    expect(db.rows('messages')[0].status).toBe('done')
    expect(db.rows('messageContents')[0].parts).toEqual([
      { type: 'step-start' },
      { type: 'text', text: 'Hello world', state: 'done' },
    ])
    expect(db.rows('streamDeltas')).toHaveLength(0)
    expect(db.rows('streams')).toHaveLength(0)
  })

  test('concurrent external patch preserves folded deltas and triggers clean resync', async () => {
    const { db, ctx } = makeStreamingFixture()

    await _appendDelta(ctx, {
      ...execution,
      baseLength: 0,
      ops: [
        { kind: 'push_part', part: { type: 'step-start' } },
        {
          kind: 'push_part',
          part: { type: 'text', text: 'Draft', state: 'streaming' },
        },
      ],
    })

    // External mutation reads folded row and appends a part via patchSegmentParts
    const hydrated = await getProcessingSegmentRow(
      ctx,
      db.rows('streams')[0] as never,
    )
    await patchSegmentParts(
      ctx,
      'message_1' as Id<'messages'>,
      hydrated!,
      [...hydrated!.parts, { type: 'plan-presentation', id: 'p1' }],
    )
    expect(db.rows('streamDeltas')).toHaveLength(0)

    // Next delta with stale baseLength returns resync without corrupting parts
    const stale = await _appendDelta(ctx, {
      ...execution,
      baseLength: 2,
      ops: [{ kind: 'append_text', partIndex: 1, delta: ' more' }],
    })
    expect(stale).toBe('resync')
    expect(db.rows('streamDeltas')).toHaveLength(0)
    expect(db.rows('messageContents')[0].parts).toEqual([
      { type: 'step-start' },
      { type: 'text', text: 'Draft', state: 'streaming' },
      { type: 'plan-presentation', id: 'p1' },
    ])
  })

  test('retry stop preserves non-empty delta output and clears whitespace-only retry deltas', async () => {
    // Non-empty retry: must NOT be treated as empty when text lives in streamDeltas
    const nonEmpty = makeStreamingFixture({
      command: { kind: 'retry', previousVersion: 1 },
      versionCount: 2,
      selectedVersion: 2,
      extraContents: [
        {
          _id: 'content_v1',
          messageId: 'message_1',
          sessionId: 'session_1',
          version: 1,
          segmentIndex: 0,
          parts: [{ type: 'text', text: 'Previous version', state: 'done' }],
        },
      ],
    })
    await _appendDelta(nonEmpty.ctx, {
      ...execution,
      baseLength: 0,
      ops: [
        {
          kind: 'push_part',
          part: { type: 'text', text: 'New partial retry', state: 'streaming' },
        },
      ],
    })
    await stopExecution(nonEmpty.ctx, nonEmpty.db.rows('streams')[0] as never)
    await _finalizeStopped(nonEmpty.ctx, { streamId: execution.streamId })
    expect(nonEmpty.db.rows('messages')[0].selectedVersion).toBe(2)
    expect(nonEmpty.db.rows('messageContents')[1].parts).toEqual([
      { type: 'text', text: 'New partial retry', state: 'done' },
    ])
    expect(nonEmpty.db.rows('streamDeltas')).toHaveLength(0)

    // Whitespace-only retry: restores previous version and deletes orphaned deltas
    const empty = makeStreamingFixture({
      command: { kind: 'retry', previousVersion: 1 },
      versionCount: 2,
      selectedVersion: 2,
      extraContents: [
        {
          _id: 'content_v1',
          messageId: 'message_1',
          sessionId: 'session_1',
          version: 1,
          segmentIndex: 0,
          parts: [{ type: 'text', text: 'Previous version', state: 'done' }],
        },
      ],
    })
    await _appendDelta(empty.ctx, {
      ...execution,
      baseLength: 0,
      ops: [
        {
          kind: 'push_part',
          part: { type: 'text', text: '   ', state: 'streaming' },
        },
      ],
    })
    await stopExecution(empty.ctx, empty.db.rows('streams')[0] as never)
    await _finalizeStopped(empty.ctx, { streamId: execution.streamId })
    expect(empty.db.rows('messages')[0].selectedVersion).toBe(1)
    expect(empty.db.rows('streamDeltas')).toHaveLength(0)
  })

  test('consumeProviderStep streams via _appendDelta, aborts on rejection, and seals cleanly on completion', async () => {
    const { db, ctx } = makeStreamingFixture()
    const calls: string[] = []
    const model = new MockLanguageModelV4({
      doStream: async () => ({
        stream: new ReadableStream({
          start(controller) {
            controller.enqueue({ type: 'stream-start', warnings: [] })
            controller.enqueue({ type: 'reasoning-start', id: 'r1' })
            controller.enqueue({
              type: 'reasoning-delta',
              id: 'r1',
              delta: 'Think',
            })
            controller.enqueue({ type: 'reasoning-end', id: 'r1' })
            controller.enqueue({ type: 'text-start', id: 'answer' })
            controller.enqueue({
              type: 'text-delta',
              id: 'answer',
              delta: 'Hello',
            })
            controller.enqueue({
              type: 'text-delta',
              id: 'answer',
              delta: ' world',
            })
            controller.enqueue({ type: 'text-end', id: 'answer' })
            controller.enqueue({
              type: 'finish',
              finishReason: { unified: 'stop', raw: undefined },
              usage: {
                inputTokens: {
                  total: 10,
                  noCache: 10,
                  cacheRead: 0,
                  cacheWrite: 0,
                },
                outputTokens: { total: 5, text: 5, reasoning: 0 },
              },
            })
            controller.close()
          },
        }),
      }),
    })

    const actionCtx = {
      runQuery: async () => true,
      runMutation: async (
        ref: Parameters<typeof getFunctionName>[0],
        args: never,
      ) => {
        const name = getFunctionName(ref)
        calls.push(name)
        if (name === 'streams:_appendDelta') return _appendDelta(ctx, args)
        if (name === 'streams:_patchMessage') return _patchMessage(ctx, args)
        return true
      },
    } as unknown as Step[0]

    const setup = {
      stream: db.rows('streams')[0],
      output: { _id: 'message_1', role: 'assistant', parts: [] },
      messages: [{ role: 'user', content: 'Hi' }],
      resolved: { languageModel: model },
      requestLog: {},
      clipWarnings: [],
      needsTitle: false,
    } as unknown as Step[2]

    await consumeProviderStep(actionCtx, execution, setup, Date.now() + 5_000)

    // Partial writes used _appendDelta, step end sealed with authoritative _patchMessage
    expect(calls.filter((name) => name === 'streams:_appendDelta').length)
      .toBeGreaterThan(0)
    expect(calls.filter((name) => name === 'streams:_patchMessage')).toHaveLength(1)
    expect(calls.at(-1)).toBe('streams:_patchMessage')
    expect(db.rows('streamDeltas')).toHaveLength(0)

    await _complete(ctx, execution)
    expect(db.rows('messages')[0].status).toBe('done')
    expect(db.rows('messageContents')[0].parts).toEqual([
      { type: 'step-start' },
      expect.objectContaining({
        type: 'reasoning',
        id: 'r1',
        text: 'Think',
        state: 'done',
      }),
      {
        type: 'text',
        text: 'Hello world',
        providerMetadata: undefined,
        state: 'done',
      },
    ])
    expect(db.rows('streamDeltas')).toHaveLength(0)

    // Verify rejected _appendDelta aborts the provider immediately
    let aborted = false
    const abortModel = new MockLanguageModelV4({
      doStream: async ({ abortSignal }) => ({
        stream: new ReadableStream({
          start(controller) {
            controller.enqueue({ type: 'stream-start', warnings: [] })
            controller.enqueue({ type: 'reasoning-start', id: 'r1' })
            controller.enqueue({
              type: 'reasoning-delta',
              id: 'r1',
              delta: 'Think',
            })
            controller.enqueue({ type: 'reasoning-end', id: 'r1' })
            controller.enqueue({ type: 'text-start', id: 'answer' })
            controller.enqueue({
              type: 'text-delta',
              id: 'answer',
              delta: 'Stop me',
            })
            abortSignal?.addEventListener(
              'abort',
              () => {
                aborted = true
                controller.close()
              },
              { once: true },
            )
          },
        }),
      }),
    })
    const rejectCtx = {
      runQuery: async () => true,
      runMutation: async (ref: Parameters<typeof getFunctionName>[0]) =>
        getFunctionName(ref) === 'streams:_appendDelta' ? 'rejected' : true,
    } as unknown as Step[0]

    const stoppedResult = await consumeProviderStep(
      rejectCtx,
      execution,
      { ...setup, resolved: { languageModel: abortModel } } as unknown as Step[2],
      Date.now() + 5_000,
    )
    expect(stoppedResult.shouldContinue).toBeNull()
    expect(aborted).toBe(true)
  })
})
