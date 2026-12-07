import type { Id } from '@cv/convex/_generated/dataModel'
import { sendMessage } from '@cv/convex/model/chat/send'
import { _claim, _handoff } from '@cv/convex/model/stream/lifecycleClaims'
import { _continue } from '@cv/convex/model/stream/lifecycleProgress'
import { _getProviderHistory } from '@cv/convex/model/stream/reads'
import { expect, test } from 'bun:test'
import {
  beginCompaction as compact,
  compactionFixture as fixture,
  finishTestStream as finish,
  sendTestMessage as send,
  sessionId,
  userId,
} from '~/tests/helpers/compaction'

test('accepts messages during compaction and reserves exactly one reply after completion', async () => {
  const state = fixture()
  const execution = await compact(state)
  const claimed = await _claim(state.ctx, execution)
  const first = await send(state)
  const second = await send(state)

  expect(state.rows('streams')).toHaveLength(1)
  expect(await state.ctx.db.get(first)).toMatchObject({ status: 'done' })
  expect(await state.ctx.db.get(second)).toMatchObject({ status: 'done' })
  expect(await state.ctx.db.get(execution.streamId)).toMatchObject({
    command: { kind: 'compact', followUpAfterCompact: true },
    contextBoundaryMessageId: 'history',
  })

  // A continuation must keep writing the summary, rather than consume arrivals.
  await _continue(state.ctx, execution)
  expect(await state.ctx.db.get(execution.streamId)).toMatchObject({
    state: { processingMessageId: claimed!.state.processingMessageId },
    contextBoundaryMessageId: 'history',
  })
  await finish(state, execution)

  const streams = state.rows('streams')
  expect(streams).toHaveLength(1)
  expect(streams[0]).toMatchObject({
    command: { kind: 'invoke' },
    contextBoundaryMessageId: first,
  })
  expect(
    await state.ctx.db.get(claimed!.state.processingMessageId),
  ).toMatchObject({
    type: 'summary',
    status: 'done',
    summaryBoundaryCreationTime: 1,
  })
  // The queued reply owns the completion notification.
  expect(state.rows('notifications')).toHaveLength(0)
})

test('preserves the compaction snapshot when a message arrives before the claim', async () => {
  const state = fixture()
  const execution = await compact(state)
  const messageId = await send(state)
  const claimed = await _claim(state.ctx, execution)

  expect(claimed).toMatchObject({
    contextBoundaryMessageId: 'history',
    contextBoundaryCreationTime: 1,
  })
  const compactHistory = await _getProviderHistory(state.ctx, execution)
  expect(compactHistory.map((message) => message._id)).toEqual([
    'history' as Id<'messages'>,
  ])
  await finish(state, execution)
  expect(state.rows('streams')[0]).toMatchObject({
    command: { kind: 'invoke' },
    contextBoundaryMessageId: messageId,
  })

  const followUp = await state.ctx.db.get(
    state.rows('streams')[0]!._id as Id<'streams'>,
  )
  const followUpExecution = {
    streamId: followUp!._id,
    generation: followUp!.generation,
  }
  const reply = await _claim(state.ctx, followUpExecution)
  expect(reply?.contextBoundaryMessageId).toBe(
    claimed!.state.processingMessageId,
  )
  const history = await _getProviderHistory(state.ctx, followUpExecution)
  expect(history.map((message) => message._id)).toContain(messageId)
  expect(history[0]?._id).toBe(claimed!.state.processingMessageId)
  expect(history.map((message) => message._id)).not.toContain('history')
})

test('a silent message does not request a reply after manual compaction', async () => {
  const state = fixture()
  const execution = await compact(state)
  await _claim(state.ctx, execution)
  const messageId = await send(state, true)
  await finish(state, execution)

  expect(await state.ctx.db.get(messageId)).toMatchObject({ status: 'done' })
  expect(state.rows('streams')).toHaveLength(0)
})

test('silent arrivals cannot cancel a reply requested by an earlier message', async () => {
  const state = fixture()
  const execution = await compact(state)
  await _claim(state.ctx, execution)
  await send(state)
  await send(state, true)
  await finish(state, execution)

  expect(state.rows('streams')).toHaveLength(1)
  expect(state.rows('streams')[0]?.command).toMatchObject({ kind: 'invoke' })
})

test('compaction without new messages finishes without invoking the agent', async () => {
  const state = fixture()
  const execution = await compact(state)
  await _claim(state.ctx, execution)
  await finish(state, execution)

  expect(state.rows('streams')).toHaveLength(0)
})

test('empty-summary handoffs keep queued messages outside the compaction boundary', async () => {
  const state = fixture()
  const execution = await compact(state)
  const claimed = await _claim(state.ctx, execution)
  await send(state)
  await _handoff(state.ctx, execution)
  const stream = await state.ctx.db.get(execution.streamId)
  const resumed = await _claim(state.ctx, {
    ...execution,
    generation: stream!.generation,
  })

  expect(resumed).toMatchObject({
    contextBoundaryMessageId: 'history',
    state: { processingMessageId: claimed!.state.processingMessageId },
    command: { kind: 'compact', followUpAfterCompact: true },
  })
})

test('an attachment-only message during automatic compaction requests a reply', async () => {
  const state = fixture()
  const execution = await compact(state)
  await state.ctx.db.patch(execution.streamId, {
    command: {
      kind: 'compact',
      autoCompact: true,
      preserveContextBoundary: true,
      followUpAfterCompact: false,
    },
  })
  await _claim(state.ctx, execution)
  const attachmentId = 'attachment' as Id<'attachments'>
  state.rows('attachments').push({
    _id: attachmentId,
    sessionId,
    uploaderId: userId,
    fileId: 'file',
    mediaType: 'image/png',
    filename: 'image.png',
  })
  const messageId = await sendMessage(state.ctx, {
    sessionId,
    content: '',
    attachments: [{ id: attachmentId }],
  })
  expect(await state.ctx.db.get(attachmentId)).toMatchObject({ messageId })
  await finish(state, execution)
  expect(state.rows('streams')).toHaveLength(1)
  expect(state.rows('streams')[0]).toMatchObject({
    command: { kind: 'invoke' },
    contextBoundaryMessageId: messageId,
  })
})

test.each([false, true])(
  'successful compaction resets every agent snapshot and releases pins (automatic: %s)',
  async (automatic) => {
    const state = fixture()
    for (const agentId of ['agent', 'other-agent']) {
      const cacheId = await state.db.insert('sessionCache', {
        sessionId,
        agentId,
        items: [],
        tools: {
          names: ['docs_work'],
          mcp: [{ name: 'docs_work', definitionRef: 'definition' }],
        },
      })
      await state.db.insert('mcpCatalogPins', {
        cacheId,
        catalogId: `catalog-${agentId}`,
      })
    }
    await state.db.insert('sessionCache', {
      sessionId: 'unrelated',
      agentId: 'agent',
      items: [],
    })
    await state.db.insert('sessionState', {
      sessionId,
      environment: { saved: 'value' },
      toolApprovals: { tools: ['read_file'] },
      stepCount: 4,
    })
    const execution = await compact(state)
    const stream = await state.db.get(execution.streamId)
    await state.db.patch(execution.streamId, {
      command: { ...(stream!.command as object), autoCompact: automatic },
    })
    await _claim(state.ctx, execution)
    await finish(state, execution)
    expect(state.rows('sessionCache')).toMatchObject([
      { sessionId: 'unrelated' },
    ])
    expect(state.rows('mcpCatalogPins')).toHaveLength(0)
    expect(state.rows('sessionState')[0]).toMatchObject({
      environment: { saved: 'value' },
      toolApprovals: { tools: ['read_file'] },
    })
  },
)

test.each(['failed', 'stopped'])(
  'unsuccessful compaction preserves the captured context (%s)',
  async (outcome) => {
    const state = fixture()
    await state.db.insert('sessionCache', {
      sessionId,
      agentId: 'agent',
      items: [],
      tools: { contextId: 'keep', names: [] },
    })
    const execution = await compact(state)
    await _claim(state.ctx, execution)
    const { _fail, _finalizeStopped } =
      await import('@cv/convex/model/stream/lifecycleTerminal')
    if (outcome === 'failed')
      await _fail(state.ctx, { ...execution, message: 'Provider failed' })
    else {
      const stream = await state.db.get(execution.streamId)
      await state.db.patch(execution.streamId, {
        state: { ...(stream!.state as object), phase: 'stopping' },
      })
      await _finalizeStopped(state.ctx, { streamId: execution.streamId })
    }
    expect(state.rows('sessionCache')).toMatchObject([
      { tools: { contextId: 'keep' } },
    ])
  },
)
