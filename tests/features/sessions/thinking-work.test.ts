import { segmentGroupsFor } from '@/lib/chat/rows'
import { summarizeWork } from '@/lib/chat/work-summary'
import { expect, test } from 'bun:test'
import { layout, message, project, text, thinking, tool } from '~/tests/helpers/work-layout'

test('standalone thoughts appear only in the header, even after a reply arrives', () => {
  const streaming = { type: 'reasoning', text: '', state: 'streaming' } as const
  for (const part of [streaming, { ...streaming, text: 'Streaming thought' }]) {
    expect(project(message([part]))).toMatchObject([
      { kind: 'header', reasoning: [{ groupIndex: 0 }] },
    ])
  }

  expect(project(message([thinking(), text('Reply')]))).toMatchObject([
    { kind: 'header', reasoning: [{ groupIndex: 0 }] },
    { kind: 'group', groupIndex: 1 },
  ])
})

test('keeps thoughts out of both collapsed and expanded work', () => {
  const withTool = message([
    thinking('first'),
    text(''),
    { type: 'step-start' },
    tool('shell', 's'),
  ])
  const folded = project(withTool)
  expect(folded.map((row) => row.kind)).toEqual(['header', 'work'])
  expect(folded[1]).toMatchObject({
    work: { groups: [{ groupIndex: 3 }] },
  })

  const [work] = layout(withTool).work
  const opened = project(withTool, new Set([work.id]))
  expect(opened.slice(2)).toMatchObject([
    { kind: 'group', groupIndex: 3, workId: work.id },
  ])

  const twoThoughts = message([
    thinking('first'),
    text(''),
    { type: 'step-start' },
    thinking('second'),
  ])
  expect(project(twoThoughts)).toMatchObject([
    {
      kind: 'header',
      reasoning: [{ groupIndex: 0 }, { groupIndex: 3 }],
    },
  ])
})

test('work summaries ignore thought durations and streaming state', () => {
  const msg = message([
    thinking('first', 10_000),
    {
      ...tool('read_file', 'read', { path: 'notes.md' }),
      state: 'output-available',
      output: 'done',
    } as ReturnType<typeof tool>,
    { type: 'reasoning', text: 'More', state: 'streaming' },
  ])
  const [work] = layout(msg).work
  expect(summarizeWork(msg.id, work, segmentGroupsFor(msg, undefined)))
    .toMatchObject({ label: 'Read 1 file', running: false })
  expect(layout(message([thinking()])).work).toHaveLength(0)
})
