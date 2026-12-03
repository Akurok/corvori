import type { ActionCtx } from '@cv/convex/_generated/server'
import { pendingShellWaits } from '@cv/convex/model/shell/waits'
import { resumeShellWaits } from '@cv/convex/model/stream/engineShellWait'
import { checkAgain, parkedCells } from '@cv/convex/model/workspaceProgram/lifecycle'
import { probe } from '@cv/convex/model/workspaceProgram/probe'
import { hasRunnableProgramDecision } from '@cv/core/workspace/program'
import { expect, spyOn, test } from 'bun:test'
import { getFunctionName } from 'convex/server'
import { fakeCtx } from '~/tests/helpers/stream-lifecycle'

test('a failed parked probe keeps reviews open until the sidecar confirms worker loss', async () => {
  const execution = { streamId: 'stream_1' as never, generation: 1 }
  const stream = {
    _id: 'stream_1',
    sessionId: 'session',
    generation: 1,
    command: { kind: 'invoke' },
    programApprovalPending: true,
    state: {
      phase: 'awaiting_approval',
      processingMessageId: 'message',
      processingContentId: 'content',
    },
  }
  const parent = {
    type: 'tool-execute',
    toolCallId: 'outer',
    cellId: 'cell',
    bootId: 'boot',
    state: 'input-available',
  }
  const child = {
    type: 'tool-write_file',
    toolCallId: 'child',
    programId: 'outer',
    state: 'approval-requested',
  }
  const row = {
    _id: 'content',
    messageId: 'message',
    version: 1,
    segmentIndex: 0,
    parts: [parent, child],
  }
  const { ctx, scheduled } = fakeCtx({ docs: [stream], contents: [row] })
  expect(await parkedCells(ctx, execution)).toEqual([{
    id: 'cell',
    bootId: 'boot',
  }])
  const action = {
    runQuery: () => parkedCells(ctx, execution),
    runMutation: (_ref: unknown, args: typeof execution & { lost: boolean }) =>
      checkAgain(ctx, args, args.lost),
  } as unknown as ActionCtx
  const fetch = spyOn(globalThis, 'fetch')
    .mockResolvedValueOnce(
      new Response('Temporarily unavailable', { status: 503 }),
    )
    .mockResolvedValueOnce(Response.json({ state: 'lost' }))
  try {
    await probe(action, execution)
    expect(row.parts[0]).toEqual(parent)
    expect(row.parts[1]).toEqual(child)
    expect(stream.state.phase).toBe('awaiting_approval')
    expect(scheduled).toHaveLength(1)
    expect(getFunctionName(scheduled[0]!.args[1] as never))
      .toBe('actions/streams:_probePrograms')

    await probe(action, execution)
  } finally {
    fetch.mockRestore()
  }
  expect(row.parts[0]).toMatchObject({ programInterrupted: true })
  expect(row.parts[1]).toMatchObject({ state: 'output-error' })
  expect(stream.programApprovalPending).toBeUndefined()
  expect(stream.state.phase).toBe('pending')
  const count = scheduled.length
  await checkAgain(ctx, execution, true)
  expect(scheduled).toHaveLength(count)
  const denied = { ...child, state: 'output-denied' }
  expect(hasRunnableProgramDecision([denied, parent])).toBe(true)
  expect(
    hasRunnableProgramDecision([denied, { ...parent, state: 'output-error' }]),
  ).toBe(false)
})

test('a resumed nested shell wait renews its parent worker before watching the job', async () => {
  const execution = { streamId: 'stream_1' as never, generation: 1 }
  const wait = {
    type: 'tool-shell',
    toolCallId: 'child',
    programId: 'outer',
    state: 'output-available',
    output: {
      jobId: 'job',
      jobNumber: 1,
      waitUntil: Date.now() + 600_000,
      status: 'running',
    },
  }
  const { ctx } = fakeCtx({
    docs: [
      {
        _id: execution.streamId,
        generation: 1,
        sessionId: 'session',
        state: {
          phase: 'streaming',
          processingMessageId: 'message',
          processingContentId: 'content',
        },
      },
      { _id: 'session' },
    ],
    contents: [{
      _id: 'content',
      parts: [{
        type: 'tool-execute',
        toolCallId: 'outer',
        cellId: 'cell',
        bootId: 'boot',
        state: 'input-available',
      }, wait],
    }],
  })
  const action = {
    runQuery: (ref: Parameters<typeof getFunctionName>[0]) => {
      switch (getFunctionName(ref)) {
        case 'shellJobs:_pendingWaits':
          return pendingShellWaits(ctx, execution)
        case 'shellOutputDeliveries:_position':
          return null
        default:
          return true
      }
    },
    runMutation: async () => true,
  } as unknown as ActionCtx
  const fetch = spyOn(globalThis, 'fetch')
    .mockResolvedValueOnce(Response.json({ state: 'running', calls: [] }))
    .mockResolvedValueOnce(new Response(
      'event: end\ndata: {"status":"done","exitCode":0}\n\n',
    ))
    .mockResolvedValueOnce(Response.json({
      status: 'done',
      exitCode: 0,
      term: 'done',
      termOffset: 0,
      bufferEnd: 4,
    }))
  try {
    expect(await resumeShellWaits(action, execution, Date.now() + 300_000))
      .toBe('settled')
    expect(String(fetch.mock.calls[0]?.[0])).toEndWith(
      '/workspace/programs/advance',
    )
    expect(JSON.parse(String(fetch.mock.calls[0]?.[1]?.body))).toEqual({
      id: 'cell',
      bootId: 'boot',
      replies: [],
      parked: false,
    })
    expect(String(fetch.mock.calls[1]?.[0])).toContain('/shell/stream?')
  } finally {
    fetch.mockRestore()
  }
})
