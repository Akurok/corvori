import { checkAgain, parkedCells } from '@cv/convex/model/workspaceProgram/lifecycle'
import { hasRunnableProgramDecision } from '@cv/core/workspace/program'
import { expect, test } from 'bun:test'
import { fakeCtx } from '~/tests/helpers/stream-lifecycle'

test('losing a parked worker closes its reviews and wakes the turn once', async () => {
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
  await checkAgain(ctx, execution, true)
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
