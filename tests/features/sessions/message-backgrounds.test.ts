import { messageBackgroundRanges } from '@/lib/chat/message-backgrounds'
import { groupNoteRows, projectNoteRows } from '@/lib/chat/note-rows'
import { buildRows } from '@/lib/chat/rows'
import type { MessageRecord } from '@/lib/chat/types'
import { expect, test } from 'bun:test'

const ids = [
  'noteLeading',
  'first',
  'note1',
  'note2',
  'second',
  'third',
  'noteBetweenSenders',
  'other',
  'noteBeforeSummary',
  'summary',
  'reset',
  'noteAfterReset',
  'last',
  'noteTrailing',
]

function transcript(groupBySender: boolean) {
  return buildRows(
    ids,
    (id) => ({
      id,
      role: 'assistant',
      parts: [{ type: 'text', text: id }],
    }),
    (id) =>
      ({
        sender: { type: 'agent', id: id === 'other' ? 'other-agent' : 'agent' },
        hidden: id.startsWith('note') || id === 'reset',
        type: id === 'summary'
          ? 'summary'
          : id === 'reset'
          ? 'contextReset'
          : undefined,
        hasChanges: id === 'first' || id === 'summary',
      }) as MessageRecord,
    undefined,
    { groupBySender },
  )
}

test.each([false, true])(
  'keeps mid-group notes in the surface and folds trailing notes into footers (expanded=%s)',
  (expanded) => {
    const rows = projectNoteRows(
      transcript(true),
      new Set(expanded ? ['notes:note1'] : []),
    )
    const ranges = messageBackgroundRanges(rows)
    expect(ranges.map(({ paletteMessageId }) => paletteMessageId)).toEqual([
      'first',
      'other',
      'last',
    ])
    expect(
      ranges.map(({ first, last }) =>
        rows.slice(first, last + 1).map((row) => row.messageId)
      ),
    ).toEqual([
      [
        'first',
        'first',
        'note1',
        ...(expanded ? ['note1', 'note2'] : []),
        'second',
        'third',
      ],
      ['other'],
      ['last'],
    ])
    const selection = new Set(['first', 'note1', 'note2', 'second', 'third'])
    expect(messageBackgroundRanges(rows, selection))
      .toMatchObject([{
        first: ranges[0].first,
        last: ranges[0].last,
        paletteMessageId: 'first',
      }])
    expect(
      messageBackgroundRanges(rows, selection, {
        includeHeaders: true,
      }),
    ).toMatchObject([{
      first: ranges[0].first - 1,
      last: ranges[0].last,
      paletteMessageId: 'first',
    }])
    expect(rows[ranges[0].last + 1]).toMatchObject({
      kind: 'footer',
      messageId: 'third',
      notes: { key: 'notes:noteBetweenSenders', messageIds: ['noteBetweenSenders'] },
    })
    expect(rows[ranges[1].last + 1]).toMatchObject({
      kind: 'footer',
      messageId: 'other',
      notes: { key: 'notes:noteBeforeSummary', messageIds: ['noteBeforeSummary'] },
    })
    expect(rows.at(-1)).toMatchObject({
      kind: 'footer',
      messageId: 'last',
      notes: { key: 'notes:noteTrailing', messageIds: ['noteTrailing'] },
    })
    expect(rows.some((row) => row.key === 'f:summary')).toBe(false)
    expect(rows.some((row) => row.key === 'c:summary')).toBe(false)
  },
)

test('keeps file change summaries inside the message surface above the detached footer', () => {
  const rows = buildRows(
    ['agent-turn'],
    (id) => ({
      id,
      role: 'assistant',
      parts: [{ type: 'text', text: 'Done' }],
    }),
    () =>
      ({
        sender: { type: 'agent', id: 'agent' },
        hasChanges: true,
        versionCount: 2,
      }) as MessageRecord,
    undefined,
    { groupBySender: true },
  )
  const ranges = messageBackgroundRanges(rows)
  expect(ranges).toHaveLength(1)
  expect(
    rows.slice(ranges[0].first, ranges[0].last + 1).map((row) => row.kind),
  ).toEqual(['group', 'changes'])
  expect(rows[ranges[0].last + 1]).toMatchObject({
    kind: 'footer',
    messageId: 'agent-turn',
  })
})

test('uses separate surfaces for repeated headers when grouping is off', () => {
  const rows = projectNoteRows(transcript(false), new Set(['notes:note1']))
  const ranges = messageBackgroundRanges(rows)
  expect(ranges.map(({ paletteMessageId }) => paletteMessageId)).toEqual([
    'first',
    'second',
    'third',
    'other',
    'last',
  ])
})

test('draws footers outside a surface unless the same surface continues', () => {
  const ids = ['empty', 'answer', 'continued']
  const rows = buildRows(
    ids,
    (id) => ({
      id,
      role: 'assistant',
      parts: id === 'empty' ? [] : [{ type: 'text', text: id }],
    }),
    (id) =>
      ({
        sender: { type: 'agent', id: id === 'empty' ? 'retried' : 'agent' },
        versionCount: 2,
      }) as MessageRecord,
    undefined,
    { groupBySender: true },
  )
  const keys = (range: { first: number; last: number }) =>
    rows.slice(range.first, range.last + 1).map((row) => row.key)

  // A message with only a header and version controls has no surface.
  expect(messageBackgroundRanges(rows).map(keys)).toEqual([
    ['g:answer:s0:text:0', 'f:answer', 'g:continued:s0:text:0:grp'],
  ])
  expect(
    messageBackgroundRanges(rows, new Set(['answer', 'continued']), {
      includeHeaders: true,
    }).map(keys),
  ).toEqual([
    ['h:answer', 'g:answer:s0:text:0', 'f:answer', 'g:continued:s0:text:0:grp'],
  ])
})

test('highlights a selected group of notes without a nearby message surface', () => {
  const ids = ['first-note', 'second-note']
  const rows = groupNoteRows(
    ids.map((id) => ({
      kind: 'hidden',
      key: `hid:${id}`,
      messageId: id,
      placement: 'standalone',
    })),
    () => false,
  )
  expect(messageBackgroundRanges(rows)).toEqual([])
  expect(messageBackgroundRanges(rows, new Set(ids))).toMatchObject([
    { first: 0, last: 2 },
  ])
})
