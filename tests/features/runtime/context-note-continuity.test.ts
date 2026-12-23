import { insertAnchoredNote, prepareContextNote } from '@cv/convex/model/stream/contextNotes'
import { _claim, _continue, _handoff } from '@cv/convex/model/stream/lifecycle'
import { prepareProviderRequest, saveProviderContinuity } from '@cv/convex/model/stream/providerRequests'
import { _getProviderHistory } from '@cv/convex/model/stream/reads'
import { trimProviderHistory } from '@cv/convex/model/stream/trimHistory'
import type { ProviderContinuityScope } from '@cv/convex/validators/providerRequests'
import type { StreamExecutionArgs } from '@cv/convex/validators/streams'
import { expect, test } from 'bun:test'
import { skillsDatabase } from '~/tests/helpers/skills-db'

const execution = { streamId: 'stream', generation: 1 } as StreamExecutionArgs
const scope = {
  providerId: 'openai',
  ownerId: 'owner',
  connectionId: 'connection',
  model: 'model',
  cacheKeyHash: 'key-hash',
  messageId: 'output',
} as ProviderContinuityScope
const continuity = { token: 'fixture-turn-state', authRevision: 'fixture-auth' }

async function fixture() {
  const f = skillsDatabase()
  let clock = 30
  const insert = f.db.insert
  f.db.insert = (table, fields) => insert(table, { ...fields, _creationTime: ++clock })
  f.rows('users').push({ _id: 'owner' })
  f.rows('agents').push({ _id: 'agent', name: 'Agent' })
  f.rows('messages').push({
    _id: 'output',
    _creationTime: 30,
    sessionId: 'session',
    role: 'assistant',
    sender: { type: 'agent', id: 'agent' },
    status: 'processing',
    selectedVersion: 1,
  })
  f.rows('messageContents').push({
    _id: 'content',
    sessionId: 'session',
    messageId: 'output',
    version: 1,
    segmentIndex: 0,
    parts: [{ type: 'text', text: 'Working on it' }],
  })
  f.rows('streams').push({
    _id: 'stream',
    _creationTime: 20,
    sessionId: 'session',
    agentId: 'agent',
    invokedBy: 'owner',
    generation: 1,
    attempt: 0,
    command: { kind: 'invoke' },
    state: {
      phase: 'streaming',
      processingMessageId: 'output',
      processingContentId: 'content',
    },
    contextBoundaryMessageId: 'user-message',
    contextBoundaryCreationTime: 10,
  })
  await prepareProviderRequest(f.ctx, { ...execution, scope })
  await saveProviderContinuity(f.ctx, {
    ...execution,
    scope,
    value: continuity,
    reset: false,
  })
  return f
}

test.each(['skills', 'workspace', 'mcp', 'sandbox'] as const)(
  '%s context is already consumed without rolling over the turn or clearing routing state',
  async (type) => {
    const f = await fixture()
    await prepareContextNote(
      f.ctx,
      {
        ...execution,
        contextId: 'catalog',
        fingerprint: 'catalog',
        content: 'Prepared context',
      },
      type,
    )
    const before = await _getProviderHistory(f.ctx, execution)
    expect(before.map((message) => message.type)).toContain(type)
    const note = before.find((message) => message.type === type)
    expect(note?.parts).toEqual([
      { type: 'text', text: '<system-note>\nPrepared context\n</system-note>' },
    ])

    expect(await _continue(f.ctx, execution)).toBe(true)
    expect(await _getProviderHistory(f.ctx, execution)).toEqual(before)
    expect(f.rows('messages')).toHaveLength(2)
    expect(
      await prepareProviderRequest(f.ctx, { ...execution, scope }),
    ).toMatchObject({
      value: continuity,
      resetReason: 'none',
    })

    // Restarting an action runs the same interjection check during claim.
    expect(await _handoff(f.ctx, execution)).toBe(true)
    const resumed = { ...execution, generation: 2 }
    expect((await _claim(f.ctx, resumed))?.state.processingMessageId).toBe(
      scope.messageId,
    )
    expect(await _getProviderHistory(f.ctx, resumed)).toEqual(before)
    expect(
      await prepareProviderRequest(f.ctx, { ...resumed, scope }),
    ).toMatchObject({
      value: continuity,
      resetReason: 'none',
    })

    await prepareContextNote(
      f.ctx,
      {
        ...resumed,
        contextId: 'catalog',
        fingerprint: 'updated',
        content: 'Updated context',
      },
      type,
    )
    const parts = f.rows('messageContents').at(-1)?.parts as { text: string }[]
    expect(parts[0].text).toStartWith(
      '<system-note>\nUpdated context\n</system-note>',
    )
    if (type === 'workspace' || type === 'skills') {
      expect(parts[0].text).toContain('<system-reminder>')
    }
  },
)

test('mode changes add context without rolling over the turn or clearing routing state', async () => {
  const f = await fixture()
  const stream = (await f.ctx.db.get(execution.streamId))!
  const note = await insertAnchoredNote(
    f.ctx,
    stream as Parameters<typeof insertAnchoredNote>[1],
    'mode',
    'Plan mode is active',
    { from: 'normal', to: 'plan' },
  )

  expect(await _continue(f.ctx, execution)).toBe(true)
  expect((await f.ctx.db.get(execution.streamId))?.state.processingMessageId)
    .toBe(scope.messageId)
  expect((await _getProviderHistory(f.ctx, execution)).map(message => message._id))
    .toContain(note)
  expect(await prepareProviderRequest(f.ctx, { ...execution, scope }))
    .toMatchObject({ value: continuity, resetReason: 'none' })
})

test.each([undefined, 'reminder'] as const)(
  'real interjections (%s) still roll over when followed by a newer MCP context note',
  async (type) => {
    const f = await fixture()
    const interjectionId = await f.db.insert('messages', {
      sessionId: 'session',
      role: type ? 'system' : 'user',
      type,
      status: 'done',
    })
    await prepareContextNote(
      f.ctx,
      { ...execution, fingerprint: 'catalog', content: 'Prepared context' },
      'mcp',
    )

    expect(await _continue(f.ctx, execution)).toBe(true)
    const stream = await f.ctx.db.get(execution.streamId)
    const messageId = stream!.state.processingMessageId!
    expect(messageId).not.toBe(scope.messageId)
    expect(stream?.contextBoundaryMessageId).toBe(interjectionId as never)
    expect(
      await prepareProviderRequest(f.ctx, {
        ...execution,
        scope: { ...scope, messageId },
      }),
    ).toMatchObject({ value: undefined, resetReason: 'new-turn' })
  },
)

test('a replaced version does not suppress the current sandbox policy note', async () => {
  const f = await fixture()
  const args = {
    ...execution,
    contextId: 'catalog',
    fingerprint: 'policy',
    content: 'Workspace sandbox',
  }
  await prepareContextNote(f.ctx, args, 'sandbox')
  const original = (await _getProviderHistory(f.ctx, execution)).find(row =>
    row.type === 'sandbox'
  )!
  await f.db.patch('output', { selectedVersion: 2 })
  await prepareContextNote(f.ctx, args, 'sandbox')
  const visible = (await _getProviderHistory(f.ctx, execution)).filter(row =>
    row.type === 'sandbox'
  )
  expect(visible).toHaveLength(1)
  expect(visible[0]?._id).not.toBe(original._id)
})

test('provider history trimming retains the current policy if its first turn is dropped', async () => {
  const policy = {
    role: 'system',
    content: '<system-note>Current shell policy</system-note>',
  } as const
  const olderPolicy = {
    role: 'system',
    content: '<system-note>Old shell policy</system-note>',
  } as const
  const latest = { role: 'user', content: 'Use the shell' } as const
  const result = await trimProviderHistory([
    olderPolicy,
    { role: 'user', content: 'A prior question' },
    { role: 'assistant', content: 'Long prior reply '.repeat(200) },
    policy,
    { role: 'user', content: 'Another prior question' },
    { role: 'assistant', content: 'Another long reply '.repeat(200) },
    latest,
  ], { tools: {}, messages: [], contextWindow: 180 }, undefined, undefined, policy)
  expect(result.messages).toEqual([policy, latest])
})
