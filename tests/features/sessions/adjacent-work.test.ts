import { resolveWorkDeletion } from '@/components/chat/messages/context-menu/work-deletion'
import { convertMessages } from '@/lib/chat/messages'
import { buildRows, findToolRow } from '@/lib/chat/rows'
import { findScrollContentRow } from '@/lib/chat/scroll-address'
import type { MessageRecord, PartMetadata } from '@/lib/chat/types'
import { createWorkIdentity } from '@/lib/chat/work-layout'
import { projectWorkRows } from '@/lib/chat/work-rows'
import type { Doc, Id } from '@cv/convex/_generated/dataModel'
import { joinSegmentsWithinBudget } from '@cv/convex/model/chat/queries'
import type { UIMessage } from 'ai'
import { expect, test } from 'bun:test'
import { lifecycleDatabase } from '~/tests/helpers/lifecycle-db'
import { message, text, thinking, tool } from '~/tests/helpers/work-layout'

const agent = {
  sender: { type: 'agent', id: 'code' },
  selectedVersion: 1,
} as MessageRecord

type Options = {
  groupBySender?: boolean
  records?: Record<string, MessageRecord>
  errors?: Record<string, PartMetadata>
  resolveWorkId?: ReturnType<typeof createWorkIdentity>
}

function transcript(messages: UIMessage[], options: Options = {}) {
  const getMessage = (id: string) => messages.find((msg) => msg.id === id) ?? null
  const getMetadata = (id: string) => options.records?.[id] ?? agent
  const rows = buildRows(
    messages.map(({ id }) => id),
    getMessage,
    getMetadata,
    (id) => options.errors?.[id],
    {
      groupBySender: options.groupBySender ?? true,
      resolveWorkId: options.resolveWorkId,
    },
  )
  const project = (open = new Set<string>()) =>
    projectWorkRows(rows, { getMessage, getMetadata, open, jobs: [] })
  const store = {
    getRows: () => rows,
    getIds: () => messages.map(({ id }) => id),
    getMessage,
    getMessageMetadata: getMetadata,
  }
  return { works: rows.filter((row) => row.kind === 'work'), project, store }
}

test('counts repeated call IDs per message and seeks to each original child', () => {
  const first = message([tool('shell', 'same')], 'first')
  const second = message(
    [tool('shell', 'same'), thinking('finished', 5900)],
    'second',
  )
  const { works, project } = transcript([first, second], {
    errors: { first: { toolErrors: ['same'] } },
  })
  expect(works).toHaveLength(1)
  const [summary] = works
  expect(summary.combined?.summary).toMatchObject({
    label: 'Ran 2 commands, thought for 5.9s',
    running: true,
  })
  const open = project(new Set([summary.work.id]))
  for (const msg of [first, second]) {
    expect(findToolRow(project(), msg, agent, 'same')).toBe(summary)
    expect(findToolRow(open, msg, agent, 'same')).toMatchObject({
      kind: 'group',
      messageId: msg.id,
      groupIndex: 0,
    })
    expect(
      findScrollContentRow(project(), msg.id, {
        kind: 'work',
        segmentIndex: 0,
        toolCallId: 'same',
      }),
    ).toBe(summary)
  }
})

test('preserves expanded work as history loads and the continuation streams', () => {
  const resolveWorkId = createWorkIdentity()
  const first = message([tool('shell', 'early')], 'first')
  const second = message([tool('shell', 'later')], 'second')
  const [original] = transcript([second], { resolveWorkId }).works
  const open = new Set([original.work.id])
  const streaming = {
    ...message([thinking('thinking'), tool('shell', 'next')], 'last'),
    status: 'processing',
  }
  const loaded = transcript([first, second, streaming], { resolveWorkId })
  expect(loaded.works).toHaveLength(1)
  expect(loaded.works[0].key).toBe(original.key)
  expect(resolveWorkDeletion(loaded.works[0], loaded.store).deletion).toBeNull()
  expect(
    loaded
      .project(open)
      .filter((row) => row.kind === 'group')
      .map((row) => row.messageId),
  ).toEqual(['first', 'second', 'last', 'last'])
  const split = transcript(
    [{ ...first, parts: [...first.parts, text()] }, second],
    { resolveWorkId },
  )
  expect(new Set(split.works.map(({ key }) => key)).size).toBe(2)
})

test('respects separate sender headers, visible footers, and note chips', () => {
  const first = message([tool('shell', 'a')], 'a')
  const second = message([tool('shell', 'b')], 'b')
  expect(
    transcript([first, second], { groupBySender: false }).works,
  ).toHaveLength(2)
  expect(
    transcript([first, second], {
      records: { a: { ...agent, versionCount: 2 } },
    }).works,
  ).toHaveLength(2)
  const records = {
    note: { ...agent, type: 'workspace' as const, hidden: true },
  }
  expect(
    transcript([first, message([text()], 'note'), second], { records }).works,
  ).toHaveLength(2)
})

test('checkpoint summaries divide adjacent work only after the turn ends', async () => {
  const messages = ['a', 'b', 'c'].map((id, index): Doc<'messages'> => ({
    _id: id as Id<'messages'>,
    _creationTime: index,
    position: String(index),
    sessionId: 'session' as Id<'sessions'>,
    sender: agent.sender,
    senderName: null,
    role: 'assistant',
    status: id === 'c' ? 'processing' : 'done',
    selectedVersion: 1,
    versionCount: 1,
    hasChanges: true,
  }))
  const db = lifecycleDatabase({
    streams: [{
      _id: 'turn',
      state: { phase: 'streaming', processingMessageId: 'c' },
    }],
    messageContents: messages.map(({ _id }) => ({
      _id: `content:${_id}`,
      messageId: _id,
      version: 1,
      segmentIndex: 0,
      parts: [tool('shell', _id)],
    })),
    changeSets: [
      {
        _id: 'capture',
        streamId: 'turn',
        messageId: 'b',
        version: 1,
        phase: 'capturing',
        fileCount: 0,
      },
    ],
  })
  const loadWork = async () => {
    const window = await joinSegmentsWithinBudget(db.ctx, messages, undefined, {
      direction: 'newer',
    })
    const loaded = convertMessages(window.messages)
    return transcript(loaded.messages, {
      records: Object.fromEntries(loaded.byId),
    }).works
  }

  const [combined, ...otherWork] = await loadWork()
  expect(otherWork).toHaveLength(0)
  expect(combined.combined?.summary.label).toBe('Ran 3 commands')

  Object.assign(db.rows('changeSets')[0], { phase: 'ready', fileCount: 1 })
  expect(await loadWork()).toHaveLength(1)

  db.rows('streams').pop()
  messages[2].status = 'done'
  expect((await loadWork()).map((row) => row.messageId)).toEqual(['a', 'c'])
})
