import { avatarGroupSelection, messageBackgroundRanges } from '@/lib/chat/message-backgrounds'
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
  'includes nearby notes in each sender surface (expanded=%s)',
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
        'noteBetweenSenders',
      ],
      ['other', 'noteBeforeSummary'],
      ['last', 'noteTrailing'],
    ])
    const selection = avatarGroupSelection(transcript(true), ids, 'first')
    expect(selection).toEqual({
      messageIds: ['first', 'note1', 'note2', 'second', 'third'],
      includesGap: false,
      noteCount: 2,
    })
    expect(messageBackgroundRanges(rows, new Set(selection!.messageIds)))
      .toMatchObject([{
        first: ranges[0].first,
        last: ranges[0].last - 1,
        paletteMessageId: 'first',
      }])
    expect(
      messageBackgroundRanges(rows, new Set(selection!.messageIds), {
        includeHeaders: true,
      }),
    ).toMatchObject([{
      first: ranges[0].first - 1,
      last: ranges[0].last - 1,
      paletteMessageId: 'first',
    }])
    expect(rows.some((row) => row.key === 'f:summary')).toBe(false)
  },
)

test('uses separate surfaces for repeated headers when grouping is off', () => {
  const rows = projectNoteRows(transcript(false), new Set(['notes:note1']))
  expect(avatarGroupSelection(transcript(false), ids, 'first')).toBeUndefined()
  const ranges = messageBackgroundRanges(rows)
  expect(ranges.map(({ paletteMessageId }) => paletteMessageId)).toEqual([
    'first',
    'second',
    'third',
    'other',
    'last',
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
