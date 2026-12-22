import { buildRows } from '@/lib/chat/rows'
import { messageDisplayRole } from '@/lib/chat/sender-groups'
import type { MessageRecord } from '@/lib/chat/types'
import type { UIMessage } from 'ai'
import { expect, test } from 'bun:test'

const record = {
  sender: { type: 'agent', id: 'code' },
} as MessageRecord
const report = {
  id: 'report',
  role: 'user',
  parts: [
    {
      type: 'shell-report',
      jobId: 'job',
      command: 'bun lint',
      status: 'done',
      exitCode: 0,
      text: 'Passed',
    },
  ],
} as unknown as UIMessage

test.each(['processing', 'done'] as const)(
  'keeps replies and background reports in one sender group (%s)',
  (status) => {
    const messages = [
      { id: 'before', role: 'assistant', parts: [], status: 'done' },
      report,
      {
        id: 'after',
        role: 'assistant',
        parts: [{ type: 'text', text: 'Finished' }],
        status,
      },
    ] as UIMessage[]
    const rows = buildRows(
      messages.map((message) => message.id),
      (id) => messages.find((message) => message.id === id)!,
      () => record,
      (id) => ({
        duration: id === 'before' ? 109000 : id === 'after' ? 37000 : 0,
      }),
      { groupBySender: true },
    )

    expect(rows.filter((row) => row.kind === 'header')).toHaveLength(1)
    expect(
      rows.find((row) => row.messageId === report.id && row.kind === 'group'),
    ).toMatchObject({
      kind: 'group',
      grouped: true,
      senderGroupId: 'before',
    })
    expect(rows.filter((row) => row.kind === 'footer')).toEqual([
      {
        kind: 'footer',
        key: 'f:after',
        messageId: 'after',
        senderGroupId: 'before',
        duration: 146000,
        actions: true,
        ...(status === 'processing' && { pending: true }),
      },
    ])
    expect(report.role).toBe('user')
  },
)

const boundaries: Array<[string, MessageRecord]> = [
  [
    'another agent',
    { sender: { type: 'agent', id: 'other' } } as MessageRecord,
  ],
  ['a human', { sender: { type: 'user', id: 'human' } } as MessageRecord],
  ['a visible system note', { ...record, type: 'workspace' }],
]

test.each(boundaries)(
  'a report keeps its boundary with %s',
  (_label, boundaryRecord) => {
    const ids = ['before', report.id, 'after']
    const rows = buildRows(
      ids,
      (id) =>
        id === report.id
          ? report
          : {
              id,
              role: 'assistant',
              parts: [{ type: 'text', text: 'Reply' }],
            },
      (id) => (id === report.id ? boundaryRecord : record),
      undefined,
      { groupBySender: true },
    )
    expect(
      rows.filter((row) => row.kind === 'header').map((row) => row.messageId),
    ).toEqual(boundaryRecord.type ? ['before', 'after'] : ids)
  },
)

test('only presents agent shell reports as assistant activity', () => {
  expect(messageDisplayRole(report, record)).toBe('assistant')
  expect(messageDisplayRole(report, undefined)).toBe('user')
  expect(
    messageDisplayRole(report, {
      sender: { type: 'user', id: 'human' },
    } as MessageRecord),
  ).toBe('user')
  expect(messageDisplayRole({ ...report, role: 'system' }, record)).toBe(
    'system',
  )
  expect(
    messageDisplayRole(
      {
        ...report,
        parts: [{ type: 'text', text: 'A prompt from another agent' }],
      },
      record,
    ),
  ).toBe('user')
})

const childReport = {
  id: 'report',
  role: 'user',
  parts: [{ type: 'subagent-report', sessionId: 'child', text: 'Done' }],
} as unknown as UIMessage
const childRecord = {
  sender: { type: 'agent', id: 'explore' },
  senderName: 'Explore',
} as MessageRecord

function childReportRows(
  ids: string[],
  records: Record<string, MessageRecord> = {},
  groupBySender = true,
) {
  return buildRows(
    ids,
    (id) =>
      id === childReport.id
        ? childReport
        : { id, role: 'assistant', parts: [{ type: 'text', text: id }] },
    (id) => id === childReport.id ? childRecord : records[id] ?? record,
    undefined,
    { groupBySender },
  )
}

test('shows a child report inline between replies from the same agent', () => {
  const rows = childReportRows(['before', 'report', 'after'])

  expect(rows.filter(({ kind }) => kind === 'header').map(row => row.messageId))
    .toEqual(['before'])
  const groups = rows.filter(({ kind }) => kind === 'group')
  expect(groups.map(row => row.messageId)).toEqual(['before', 'report', 'after'])
  expect(groups[1]).toMatchObject({ grouped: true, senderGroupId: 'before' })
  expect(rows.filter(({ kind }) => kind === 'footer').map(row => row.messageId))
    .toEqual(['after'])
})

test('keeps the previous reply as the footer owner until the parent answers', () => {
  const rows = childReportRows(['before', 'report'])
  expect(rows.at(-2)?.messageId).toBe('report')
  expect(rows.at(-1)).toMatchObject({
    kind: 'footer',
    messageId: 'before',
    senderGroupId: 'before',
    actions: true,
  })
})

test('keeps a header when another parent agent replies after a report', () => {
  const rows = childReportRows(['before', 'report', 'after'], { after: childRecord })
  expect(rows.filter(({ kind }) => kind === 'header').map(row => row.messageId))
    .toEqual(['before', 'after'])
})

test('keeps reports standalone when there is no preceding assistant group', () => {
  const rows = childReportRows(['report', 'after'])
  expect(rows.filter(({ kind }) => kind === 'header').map(row => row.messageId))
    .toEqual(['report', 'after'])

  const ungrouped = childReportRows(['before', 'report', 'after'], {}, false)
  expect(ungrouped.filter(({ kind }) => kind === 'header').map(row => row.messageId))
    .toEqual(['before', 'report', 'after'])
})
