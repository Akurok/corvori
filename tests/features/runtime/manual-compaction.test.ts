import type { Id } from '@cv/convex/_generated/dataModel'
import type { ActionCtx } from '@cv/convex/_generated/server'
import { insertCommandChip } from '@cv/convex/model/chat/commandChips'
import { compact as requestCompaction } from '@cv/convex/model/chat/commands'
import { autoCompact } from '@cv/convex/model/chat/scheduling'
import { executeResume } from '@cv/convex/model/chat/send'
import { patchState } from '@cv/convex/model/session/state'
import { compactBeforeDispatch } from '@cv/convex/model/stream/engineCompaction'
import { _claim } from '@cv/convex/model/stream/lifecycleClaims'
import { _continue } from '@cv/convex/model/stream/lifecycleProgress'
import { completeStream } from '@cv/convex/model/stream/lifecycleTerminal'
import { _startManualCompaction } from '@cv/convex/model/stream/manualCompaction'
import { _getProviderHistory } from '@cv/convex/model/stream/reads'
import type { StreamExecutionArgs } from '@cv/convex/validators/streams'
import { expect, test } from 'bun:test'
import { beginCompaction as compact, compactionFixture as fixture, finishTestStream as finish, sendTestMessage as send, sessionId, userId } from '~/tests/helpers/compaction'

function currentExecution(state: ReturnType<typeof fixture>) {
  const stream = state.rows('streams')[0]!
  return {
    streamId: stream._id as Id<'streams'>,
    generation: stream.generation as number,
  }
}

test('runs one manual compaction at the first settled tool step and resumes the turn', async () => {
  const state = fixture()
  await send(state)
  const execution = currentExecution(state)
  const claimed = (await _claim(state.ctx, execution))!

  const request = { sessionId, extraInstructions: 'Preserve the tool result' }
  expect(await requestCompaction(state.ctx, request)).toEqual({ queued: true })
  await expect(requestCompaction(state.ctx, request)).rejects.toThrow(
    'Compaction is already queued',
  )

  const pending = {
    type: 'tool-lookup',
    state: 'approval-responded',
    toolCallId: 'call',
  }
  const contentId = claimed.state.processingContentId!
  await state.ctx.db.patch(contentId, { parts: [pending] })
  expect(await _continue(state.ctx, execution)).toBe(true)
  expect(currentExecution(state)).toEqual(execution)

  const result = {
    ...pending,
    state: 'output-available',
    input: {},
    output: 'Tool result',
  }
  await state.ctx.db.patch(contentId, { parts: [result] })
  expect(await _continue(state.ctx, execution)).toBe(false)
  const summary = currentExecution(state)
  expect(summary.streamId).toBe(execution.streamId)
  expect(summary.generation).toBeGreaterThan(execution.generation)
  expect((await _claim(state.ctx, summary))?.command).toMatchObject({
    kind: 'compact',
    instructions: request.extraInstructions,
  })
  expect(await _getProviderHistory(state.ctx, summary)).toContainEqual(
    expect.objectContaining({ parts: [result] }),
  )

  await expect(requestCompaction(state.ctx, request)).rejects.toThrow(
    'Compaction is already running',
  )
  expect(state.rows('sessionState')[0]?.commandQueue).toEqual([])
  expect(state.rows('messages').filter(({ type }) => type === 'command'))
    .toEqual([
      expect.objectContaining({
        extra: expect.objectContaining({ status: 'ran' }),
      }),
    ])
  await finish(state, summary)
  expect((await _claim(state.ctx, currentExecution(state)))?.command.kind)
    .toBe('invoke')
})

test('checks manual compaction before provider dispatch after claiming a turn', async () => {
  const state = fixture()
  await state.ctx.db.patch('history' as Id<'messages'>, { role: 'assistant' })
  const input = await send(state)
  const execution = currentExecution(state)
  await requestCompaction(state.ctx, { sessionId })
  const claimed = (await _claim(state.ctx, execution))!
  const action = {
    runMutation: (_ref: unknown, args: StreamExecutionArgs) =>
      _startManualCompaction(state.ctx, args),
  } as unknown as ActionCtx

  expect(await compactBeforeDispatch(action, execution, {
    stream: claimed,
    manualCompactionQueued: true,
    trimContext: true,
    systemPrompt: '',
    messages: [],
    tools: {},
  })).toBe(true)
  const summary = currentExecution(state)
  await _claim(state.ctx, summary)
  expect((await _getProviderHistory(state.ctx, summary)).map(({ _id }) => _id))
    .toEqual(['history' as Id<'messages'>])
  await finish(state, summary)
  const reply = currentExecution(state)
  await _claim(state.ctx, reply)
  expect((await _getProviderHistory(state.ctx, reply)).map(({ _id }) => _id))
    .toContain(input)
})

test('gives manual compaction priority at turn end and preserves an unread message', async () => {
  const state = fixture()
  await send(state)
  const execution = currentExecution(state)
  await _claim(state.ctx, execution)
  await autoCompact(state.ctx, { sessionId })
  await requestCompaction(state.ctx, { sessionId })
  const unread = await send(state)
  await finish(state, execution)

  expect(state.rows('streams')).toHaveLength(1)
  const summary = currentExecution(state)
  expect((await _claim(state.ctx, summary))?.command).toMatchObject({
    kind: 'compact',
    followUpAfterCompact: true,
  })
  expect(state.rows('scheduledEvents')).toHaveLength(0)
  expect((await _getProviderHistory(state.ctx, summary)).map(({ _id }) => _id))
    .not.toContain(unread)
  await finish(state, summary)
  const reply = currentExecution(state)
  expect((await _claim(state.ctx, reply))?.command.kind).toBe('invoke')
  expect((await _getProviderHistory(state.ctx, reply)).map(({ _id }) => _id))
    .toContain(unread)
})

test('clears a legacy duplicate queued during an already running compaction', async () => {
  const state = fixture()
  const current = await compact(state)
  await _claim(state.ctx, current)
  const command = { name: 'compact' as const }
  const duplicate = await insertCommandChip(
    state.ctx,
    sessionId,
    userId,
    command,
    'queued',
  )
  await patchState(state.ctx, sessionId, {
    commandQueue: [{ ...command, invokedBy: userId, messageId: duplicate }],
  })

  await finish(state, current)
  expect(state.rows('streams')).toHaveLength(0)
  expect(state.rows('sessionState')[0]?.commandQueue).toEqual([])
  expect((await state.ctx.db.get(duplicate))?.extra).toMatchObject({
    status: 'cancelled',
  })
})

test('preserves an explicit handoff while servicing a queued compaction', async () => {
  const state = fixture()
  await send(state)
  const source = (await _claim(state.ctx, currentExecution(state)))!
  const nextAgent = await state.ctx.db.insert('agents', {
    ownerId: userId,
    name: 'Next agent',
  })
  await state.ctx.db.insert('sessionAgents', {
    sessionId,
    agentId: nextAgent,
    addedBy: userId,
  })
  await state.ctx.db.patch(sessionId, { activeAgentId: nextAgent })
  await state.ctx.db.patch(source.state.processingContentId!, {
    parts: [{ type: 'text', text: 'Handing over to the next agent' }],
  })
  await requestCompaction(state.ctx, { sessionId })

  await completeStream(state.ctx, source, { handOff: { invokedBy: userId } })
  const successor = currentExecution(state)
  expect(await _claim(state.ctx, successor)).toMatchObject({
    agentId: nextAgent,
    command: { kind: 'invoke' },
  })
  expect(await _startManualCompaction(state.ctx, successor)).toBe(true)
  const summary = currentExecution(state)
  await _claim(state.ctx, summary)
  await finish(state, summary)
  expect(await _claim(state.ctx, currentExecution(state))).toMatchObject({
    agentId: nextAgent,
    command: { kind: 'invoke' },
  })
})

test('seals a resumed historical reply at the step boundary before compacting', async () => {
  const state = fixture()
  await state.ctx.db.patch(sessionId, { title: 'Historical reply' })
  await send(state)
  const original = currentExecution(state)
  await _claim(state.ctx, original)
  await finish(state, original)

  const session = (await state.ctx.db.get(sessionId))!
  await executeResume(state.ctx, session, userId)
  const resumed = currentExecution(state)
  const reply = (await _claim(state.ctx, resumed))!
  await requestCompaction(state.ctx, { sessionId })

  expect(await _continue(state.ctx, resumed)).toBe(false)
  expect(await state.ctx.db.get(reply.state.processingMessageId))
    .toMatchObject({ status: 'done' })
  const summary = currentExecution(state)
  expect((await _claim(state.ctx, summary))?.command.kind).toBe('compact')
  await finish(state, summary)
  expect(state.rows('streams')).toHaveLength(0)
})
