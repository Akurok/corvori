import { earliestUnconsumedMessage } from '@cv/convex/model/stream/lifecycle'
import { consumeInterjections } from '@cv/convex/model/stream/lifecycleProgress'
import { trackJob } from '@cv/convex/model/tool/shellTools'
import type { ShellToolOutput } from '@cv/core/types/tools'
import { describe, expect, test } from 'bun:test'
import type { Row } from '~/tests/helpers/shell-report'
import { fakeCtx, output, owner } from '~/tests/helpers/shell-report'

describe('earliestUnconsumedMessage', () => {
  const boundaryStream = {
    _id: 'stream_1',
    sessionId: 'session_1',
    contextBoundaryCreationTime: 0,
  } as never

  const message = (
    overrides: Record<string, unknown> & { _id: string },
  ): Row => ({
    sessionId: 'session_1',
    role: 'user',
    sender: { type: 'agent', id: 'agent_coder' },
    ...overrides,
  })

  test('looks past a user-killed report to the next candidate', async () => {
    const { ctx } = fakeCtx({
      messages: [
        message({
          _id: 'msg_killed',
          _creationTime: 10,
          extra: { userKilled: true },
        }),
        message({ _id: 'msg_report', _creationTime: 20 }),
      ],
    })

    const found = (await earliestUnconsumedMessage(
      ctx,
      boundaryStream,
    )) as Row | null

    expect(found?._id).toBe('msg_report')
  })

  test.each([{ userKilled: true }, { shellJobLost: true }])(
    'does not schedule a follow-up for report marker %j',
    async (extra) => {
      const { ctx } = fakeCtx({
        messages: [message({ _id: 'msg_report', _creationTime: 10, extra })],
      })

      expect(await earliestUnconsumedMessage(ctx, boundaryStream)).toBeNull()
    },
  )

  test('prefers the earliest of late user messages and reports', async () => {
    const sender = { type: 'user', id: owner }
    const { ctx } = fakeCtx({
      messages: [
        message({ _id: 'msg_report', _creationTime: 20 }),
        message({ _id: 'msg_user', _creationTime: 5, sender }),
        message({
          _id: 'msg_command',
          _creationTime: 3,
          type: 'command',
          sender,
        }),
        message({
          _id: 'msg_context_reset',
          _creationTime: 4,
          type: 'contextReset',
          sender,
        }),
      ],
    })

    const found = (await earliestUnconsumedMessage(
      ctx,
      boundaryStream,
    )) as Row | null

    expect(found?._id).toBe('msg_user')
  })
})

test('a late lost report does not interrupt an active turn', async () => {
  const current = { _id: 'msg_work', _creationTime: 10, selectedVersion: 1 }
  const { ctx, patches } = fakeCtx({
    docs: [current],
    messages: [{
      _id: 'msg_lost',
      _creationTime: 20,
      sessionId: 'session_1',
      role: 'user',
      sender: { type: 'agent', id: 'agent_coder' },
      extra: { shellJobLost: true },
    }],
  })
  const stream = {
    _id: 'stream_1',
    sessionId: 'session_1',
    command: { kind: 'invoke' },
    state: { processingMessageId: current._id },
  } as never

  expect(await consumeInterjections(ctx, stream)).toBe(false)
  expect(patches).toHaveLength(0)
})

describe('trackJob', () => {
  function tracker() {
    const watched: unknown[] = []
    const released: string[] = []
    const context = {
      watchJob: async (job: unknown) => {
        watched.push(job)
      },
      releaseJob: async (jobId: string) => {
        released.push(jobId)
      },
    } as never
    return { context, watched, released }
  }

  async function* yields(...outputs: ShellToolOutput[]) {
    for (const value of outputs) yield value
  }

  const ref = { command: 'bun run build', toolCallId: 'tc_1' }

  test('passes every output through untouched', async () => {
    const { context } = tracker()
    const outputs = yields(output({ status: 'running' }), output())

    const seen = []
    for await (const value of trackJob(outputs, context, ref)) seen.push(value)

    expect(seen.map(({ status }) => status)).toEqual(['running', 'done'])
  })

  test('watches a job the call left running in the background', async () => {
    const { context, watched, released } = tracker()
    const outputs = yields(output({ status: 'background', text: '' }))

    for await (const _ of trackJob(outputs, context, ref));

    expect(watched).toEqual([
      { command: 'bun run build', toolCallId: 'tc_1', jobId: 'shell-1' },
    ])
    expect(released).toHaveLength(0)
  })

  test('releases a job the agent watched to its end itself', async () => {
    const { context, watched, released } = tracker()

    for await (const _ of trackJob(yields(output()), context, ref));

    expect(watched).toHaveLength(0)
    expect(released).toEqual(['shell-1'])
  })

  test('defers releasing agent reads until their output has been saved', async () => {
    const { context, released } = tracker()
    for await (const _ of trackJob(yields(output()), context, {
      ...ref,
      deferRelease: true,
    }));
    expect(released).toEqual([])
  })

  test('ignores a call that never got a job', async () => {
    const { context, watched, released } = tracker()
    const outputs = yields(output({ jobId: '', status: 'killed' }))

    for await (const _ of trackJob(outputs, context, ref));

    expect(watched).toHaveLength(0)
    expect(released).toHaveLength(0)
  })
})
