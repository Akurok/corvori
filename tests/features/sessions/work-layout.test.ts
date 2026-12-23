import { activeWorkSource } from '@/lib/chat/adjacent-work'
import { buildRows, findToolRow, rowKeysEqual, segmentGroupsFor } from '@/lib/chat/rows'
import { findScrollContentRow } from '@/lib/chat/scroll-address'
import type { MessageRecord } from '@/lib/chat/types'
import { buildWorkLayout, createWorkIdentity } from '@/lib/chat/work-layout'
import { projectWorkRows } from '@/lib/chat/work-rows'
import { createWorkExpansionStore } from '@/lib/chat/work-state'
import { summarizeWork } from '@/lib/chat/work-summary'
import type { ShellJobSummary } from '@cv/core/types/tools'
import type { PlanPresentationPart } from '@cv/core/utils/presented-plan'
import { describe, expect, test } from 'bun:test'
import type { Part } from '~/tests/helpers/work-layout'
import { layout, message, meta, project, rows, text, thinking, tool } from '~/tests/helpers/work-layout'

describe('work stretches', () => {
  test('text separates runs while empty text and step boundaries do not', () => {
    const msg = message([
      text(),
      thinking(),
      tool('read_file', 'r', { path: 'a' }),
      text(''),
      { type: 'step-start' },
      tool('shell', 's'),
      text(),
      tool('edit_file', 'e'),
      text('done'),
    ])
    const result = layout(msg)
    expect(result.work.map((work) => work.toolCallIds)).toEqual([
      ['r', 's'],
      ['e'],
    ])
    expect(project(msg).map((row) => row.kind)).toEqual([
      'header',
      'group',
      'work',
      'group',
      'work',
      'group',
    ])
    expect(result.work[0].groups.map((group) => group.groupIndex)).toEqual([
      2,
      5,
    ])
  })

  test.each([
    tool('visualize', 'graph'),
    tool('ask', 'q'),
    tool('task', 't'),
    { type: 'file', mediaType: 'image/png', url: 'attachment:image' } as Part,
    { type: 'plan-link', snapshot: { status: 'draft' } } as unknown as Part,
    { type: 'file-link', path: 'a.ts' } as unknown as Part,
  ])(
    'keeps questions, sub-agents, and deliverables outside work',
    (separator) => {
      const result = layout(
        message([tool('shell', 'a'), separator, tool('shell', 'b')]),
      )
      expect(result.work).toHaveLength(2)
      expect(result.groups[1].workId).toBeUndefined()
    },
  )

  test('keeps plan changes in work and places the review between work runs', () => {
    const presentation: PlanPresentationPart = {
      type: 'plan-presentation',
      presentationId: 'review',
      afterToolCallId: 'exec',
    }
    const msg = message([
      tool('write_plan', 'write'),
      tool('shell', 'before-edit'),
      tool('edit_plan', 'edit'),
      thinking(),
      presentation as unknown as Part,
      tool('shell', 'after'),
    ])
    expect(layout(msg).work.map((work) => work.toolCallIds)).toEqual([
      ['write', 'before-edit', 'edit'],
      ['after'],
    ])
    const projected = project(msg)
    expect(projected.map((row) => row.kind)).toEqual([
      'header',
      'work',
      'plan',
      'work',
    ])
    expect(projected.find((row) => row.kind === 'plan')).toMatchObject({
      presentationId: presentation.presentationId,
    })
  })

  test('a failed plan write stays in work', () => {
    const messageWithFailure = message([
      tool('shell', 'before'),
      {
        type: 'tool-write_plan',
        toolCallId: 'failed-write',
        state: 'output-error',
        input: { content: '' },
        errorText: 'The plan is empty.',
      },
      tool('shell', 'after'),
    ])
    expect(project(messageWithFailure).map((row) => row.kind)).toEqual([
      'header',
      'work',
    ])
  })

  test('keeps consecutive sub-agents visible between folded work across segments', () => {
    const msg = message([
      tool('shell', 'before'),
      tool('task', 'first'),
      { type: 'step-start' },
      tool('task', 'second'),
      tool('read_file', 'after', { path: 'a' }),
    ])
    const record = meta([1, 3, 1])
    const result = layout(msg, record)
    expect(result.work.map((work) => work.toolCallIds)).toEqual([
      ['before'],
      ['after'],
    ])
    const folded = project(msg, new Set(), [], record)
    expect(folded.map((row) => row.kind)).toEqual([
      'header',
      'work',
      'group',
      'work',
    ])
    for (const id of ['first', 'second']) {
      expect(findToolRow(folded, msg, record, id)).toMatchObject({
        kind: 'group',
        segmentIndex: 1,
        groupIndex: 0,
      })
    }
    const opened = project(
      msg,
      new Set(result.work.map((work) => work.id)),
      [],
      record,
    )
    expect(findToolRow(opened, msg, record, 'first')).toEqual(folded[2])
  })

  test('task-only messages create no work block', () => {
    const msg = message([tool('task', 't')])
    expect(layout(msg).work).toHaveLength(0)
    expect(project(msg).map((row) => row.kind)).toEqual(['header', 'group'])
  })

  test('groups all standalone thoughts into the header without leaving earlier thoughts inline', () => {
    const msg = message([thinking('old'), text(), thinking('latest')])
    const projected = project(msg)
    expect(projected.map((row) => row.kind)).toEqual(['header', 'group'])
    expect(
      projected
        .filter((row) => row.kind === 'group')
        .map((row) => row.groupIndex),
    ).toEqual([1])
    expect(projected[0]).toMatchObject({
      reasoning: [
        { messageId: 'm', segmentIndex: 0, groupIndex: 0 },
        { messageId: 'm', segmentIndex: 0, groupIndex: 2 },
      ],
    })
  })

  test('tools need no preceding text and streaming empty thinking still updates the header', () => {
    const msg = message([
      tool('shell', 's'),
      { type: 'reasoning', text: '', state: 'streaming' },
    ])
    expect(project(msg).map((row) => row.kind)).toEqual(['header', 'work'])
    expect(rows(msg)[0]).toMatchObject({ reasoning: [{ groupIndex: 1 }] })
  })

  test('joins segments without replacing original child addresses', () => {
    const msg = message([
      thinking(),
      tool('read_file', 'a'),
      tool('shell', 'b'),
      text(),
    ])
    const record = meta([2, 2], 3)
    const result = layout(msg, record)
    expect(result.work).toHaveLength(1)
    expect(result.work[0].partial).toBe(true)
    expect(result.work[0].groups).toEqual([
      { segmentIndex: 3, groupIndex: 1 },
      { segmentIndex: 4, groupIndex: 0 },
    ])
    expect(
      findToolRow(project(msg, new Set(), [], record), msg, record, 'b')?.kind,
    ).toBe('work')
  })

  test('does not mark an interior stretch as partial', () => {
    const msg = message([text(), tool('shell', 's'), text()])
    expect(
      layout(msg, { ...meta([3], 2), hasNewerSegments: true }).work[0].partial,
    ).toBe(false)
  })

  test('preserves user commands and typed reports', () => {
    const msg = message([tool('shell', 's')])
    expect(layout({ ...msg, role: 'user' }).work).toHaveLength(0)
    expect(layout(msg, { type: 'summary' } as MessageRecord).work).toHaveLength(
      0,
    )
  })
})

test('impersonated thinking appears only in the header while user tools stay inline', () => {
  const msg = {
    ...message([thinking(), tool('shell', 's'), text('on your behalf')]),
    role: 'user' as const,
  }
  expect(project(msg).map((row) => row.kind)).toEqual([
    'header',
    'group',
    'group',
  ])
  expect(rows(msg)[0]).toMatchObject({ reasoning: [{ groupIndex: 0 }] })
  expect(layout(msg).groups.map((group) => group.groupIndex)).toEqual([1, 2])
  expect(layout(msg).work).toHaveLength(0)
})

test('context summaries own their thoughts without extra rows', () => {
  const msg = message([thinking(), text()])
  const record = { type: 'summary' } as MessageRecord
  const summary = rows(msg, record)
  expect(summary).toMatchObject([{
    kind: 'group',
    groupIndex: 1,
    summary: true,
    reasoning: [{ messageId: msg.id, segmentIndex: 0, groupIndex: 0 }],
  }])
  expect(
    findScrollContentRow(summary, msg.id, {
      kind: 'group',
      segmentIndex: 0,
      groupIndex: 0,
    }),
  ).toBe(summary[0])
})

describe('work summaries', () => {
  test('uses the newest nonblank exec description across grouped continuations', () => {
    const first = message([
      tool('exec', 'first', { desc: 'Read the files' }),
    ], 'a')
    const next = message([
      tool('exec', 'next', { desc: '  check the results  ' }),
      tool('exec', 'blank', { desc: '  ' }),
      tool('shell', 'shell', { desc: 'List files' }),
    ], 'b')
    const record = { sender: { type: 'agent', id: 'agent' } } as MessageRecord
    const grouped = buildRows(
      [first.id, next.id],
      (id) => id === first.id ? first : next,
      () => record,
      undefined,
      { groupBySender: true },
    )
    const work = grouped.find((row) => row.kind === 'work')!
    expect(work.combined?.summary).toMatchObject({
      label: 'check the results',
      running: true,
      descriptions: [
        { messageId: 'a', kind: 'exec', text: 'Read the files' },
        { messageId: 'b', kind: 'exec', text: 'check the results' },
        { messageId: 'b', kind: 'shell', text: 'List files' },
      ],
    })
    expect(activeWorkSource(work, 'b')?.messageId).toBe('b')
    expect(activeWorkSource(work, 'a')).toBeUndefined()
  })

  test('uses the latest shell description and excludes poll, raw command and partial input', () => {
    const partial = {
      ...tool('shell', 'partial', { desc: 'Still typ' }),
      state: 'input-streaming',
    }
    const msg = message([
      tool('shell', 'new', { desc: 'Scan files' }),
      tool('shell', 'old', { description: '  Read results  ' }),
      tool('shell', 'blank', { desc: ' ', cmd: 'pwd' }),
      tool('shell_output', 'poll', { desc: 'Poll results' }),
      partial as Part,
      text('Done'),
    ])
    const work = rows(msg).find((row) => row.kind === 'work')!
    const summary = summarizeWork(msg.id, work.work, segmentGroupsFor(msg, undefined))
    expect(summary.label).toBe('Read results')
    expect(summary.descriptions.map(({ text }) => text)).toEqual([
      'Scan files',
      'Read results',
    ])
    expect(activeWorkSource(work, msg.id)).toBeUndefined()
  })

  test('labels skill listings once without counting them as other tools', () => {
    for (const count of [1, 3]) {
      const msg = message(
        Array.from({ length: count },
          (_, index) => tool('list_skills', `skills-${index}`, { search: 'game' })),
      )
      expect(
        summarizeWork(msg.id, layout(msg).work[0], segmentGroupsFor(msg, undefined))
          .label,
      ).toBe('Listed skills')
    }

    const mixed = message([
      tool('read_file', 'file', { path: 'SKILL.md' }),
      tool('list_skills', 'skills'),
      tool('custom', 'other'),
    ])
    expect(
      summarizeWork(mixed.id, layout(mixed).work[0], segmentGroupsFor(mixed, undefined))
        .label,
    ).toBe('Read 1 file, listed skills, ran 1 tool')
  })

  test('deduplicates file paths per category and counts output polls as tools', () => {
    const msg = message([
      tool('read_file', 'r1', { path: 'a' }),
      tool('read_file', 'r2', { path: 'a', offset: 10 }),
      tool('write_file', 'w', { path: 'a' }),
      tool('edit_file', 'e', { path: 'a' }),
      tool('edit_file', 'e2', { path: 'b' }),
      tool('shell', 's'),
      tool('shell_output', 'o'),
      tool('custom', 'c'),
    ])
    const result = summarizeWork(
      msg.id,
      layout(msg).work[0],
      segmentGroupsFor(msg, undefined),
    )
    expect(result).toMatchObject({
      label: 'Read 1 file, edited 2 files, ran 1 command, ran 2 tools',
      running: true,
    })
  })

  test('keeps failed work folded and stops showing it as running', () => {
    const msg = message([
      {
        ...tool('shell', 's'),
        state: 'output-error',
        errorText: 'failed',
      } as Part,
    ])
    expect(
      summarizeWork(msg.id, layout(msg).work[0], segmentGroupsFor(msg, undefined)),
    ).toMatchObject({ label: 'Ran 1 command', running: false })
    expect(project(msg).map((row) => row.kind)).toEqual(['header', 'work'])
  })

  test('uses tool error metadata to settle a pending call with unknown inputs', () => {
    const pending = message([tool('edit_file', 'e')])
    const [work] = layout(pending).work
    const groups = segmentGroupsFor(pending, undefined)

    expect(summarizeWork(pending.id, work, groups)).toMatchObject({
      label: 'Ran 1 tool',
      running: true,
    })
    expect(summarizeWork(pending.id, work, groups, ['e'])).toMatchObject({
      label: 'Ran 1 tool',
      running: false,
    })
  })

  test('counts attachment read operations without implying unique files', () => {
    const reference = 'attachment:token/notes.txt'
    const msg = message([
      tool('read_attachment', 'a', { reference, offset: 0, limit: 65_536 }),
      tool('read_attachment', 'b', {
        reference,
        offset: 65_536,
        limit: 65_536,
      }),
    ])

    expect(
      summarizeWork(msg.id, layout(msg).work[0], segmentGroupsFor(msg, undefined))
        .label,
    ).toBe('Read attachment ×2')
  })

  test('distinguishes workspace files from attachments', () => {
    const msg = message([
      tool('read_file', 'file', { path: 'notes.txt' }),
      tool('read_attachment', 'attachment', {
        reference: 'attachment:token/notes.txt',
      }),
    ])

    expect(
      summarizeWork(msg.id, layout(msg).work[0], segmentGroupsFor(msg, undefined))
        .label,
    ).toBe('Read 1 file, read attachment')
  })

  test('counts searches, tail reads, and continuations together', () => {
    const msg = message([
      tool('read_attachment', 'search', { pattern: 'private pattern' }),
      tool('read_attachment', 'tail', { from: 'end' }),
      tool('read_attachment', 'tail-search', {
        from: 'end',
        pattern: 'private pattern',
      }),
      tool('read_attachment', 'continuation', { operationId: 'private-id' }),
    ])
    expect(
      summarizeWork(msg.id, layout(msg).work[0], segmentGroupsFor(msg, undefined))
        .label,
    ).toBe('Read attachment ×4')
  })
})

describe('work visibility and identity', () => {
  test('expansion survives segment extension and is isolated by version', () => {
    const identity = createWorkIdentity()
    const initial = message([tool('shell', 'later')])
    const first = buildWorkLayout(
      initial,
      meta([1], 1),
      segmentGroupsFor(initial, meta([1], 1)),
      identity,
    ).work[0]
    const state = createWorkExpansionStore()
    state.setOpen(first.id, true)
    const extended = message([
      tool('read_file', 'earlier'),
      tool('shell', 'later'),
      tool('edit_file', 'new'),
    ])
    const record = meta([1, 2])
    const work = buildWorkLayout(
      extended,
      record,
      segmentGroupsFor(extended, record),
      identity,
    ).work[0]
    expect(work.id).toBe(first.id)
    expect(state.getSnapshot().has(work.id)).toBe(true)
    const nextVersion = buildWorkLayout(
      extended,
      { ...record, selectedVersion: 2 },
      segmentGroupsFor(extended, record),
      identity,
    ).work[0]
    expect(state.getSnapshot().has(nextVersion.id)).toBe(false)
    state.setOpen(work.id, false)
    expect(state.getSnapshot().size).toBe(0)
  })

  test('only waiting foreground terminals escape, retaining the group key', () => {
    const msg = message([tool('shell', 's1'), tool('shell', 's2')])
    const work = layout(msg).work[0]
    const job = {
      jobId: 'job',
      toolCallId: 's2',
      status: 'running',
      waiting: true,
      background: false,
    } as ShellJobSummary
    const closed = project(msg, new Set(), [job])
    const open = project(msg, new Set([work.id]), [job])
    expect(closed).toHaveLength(3)
    expect(closed[2]).toMatchObject({
      kind: 'group',
      promotedToolCallIds: ['s2'],
    })
    expect(open[3].key).toBe(closed[2].key)
    expect(open[3]).not.toHaveProperty('promotedToolCallIds')
    const closing = projectWorkRows(rows(msg), {
      open: new Set(),
      transitions: new Map([
        [
          work.id,
          {
            phase: 'closing',
            mountedRows: new Set([open[3].key]),
          },
        ],
      ]),
      jobs: [job],
      getMessage: () => msg,
      getMetadata: () => undefined,
    })
    expect(closing).toEqual(closed)
    for (const inactive of [
      { ...job, waiting: false },
      { ...job, background: true },
      { ...job, status: 'done' as const },
    ]) {
      expect(project(msg, new Set(), [inactive])).toHaveLength(2)
    }
  })

  test('does not promote an old terminal with a reused call id', () => {
    const msg = message([
      {
        ...tool('shell', 's'),
        state: 'output-available',
        output: { jobId: 'old', status: 'done' },
      } as Part,
    ])
    const job = {
      jobId: 'new',
      toolCallId: 's',
      status: 'running',
      waiting: true,
      background: false,
    } as ShellJobSummary
    expect(project(msg, new Set(), [job])).toHaveLength(2)
  })

  test('shared sender header collects thoughts across grouped messages without changing its key', () => {
    const msgs = [
      message([thinking('first')], 'a'),
      message([thinking('second'), text('Reply')], 'b'),
    ]
    const record = { sender: { type: 'agent', id: 'agent' } } as MessageRecord
    const grouped = buildRows(
      ['a', 'b'],
      (id) => msgs.find((m) => m.id === id)!,
      () => record,
      undefined,
      { groupBySender: true },
    )
    expect(grouped[0]).toMatchObject({
      key: 'h:a',
      messageId: 'a',
      reasoning: [
        { messageId: 'a', segmentIndex: 0, groupIndex: 0 },
        { messageId: 'b', segmentIndex: 0, groupIndex: 0 },
      ],
    })
    const projected = projectWorkRows(grouped, {
      open: new Set(),
      jobs: [],
      getMessage: (id) => msgs.find((msg) => msg.id === id) ?? null,
      getMetadata: () => record,
    })
    expect(projected).toMatchObject([
      { kind: 'header', messageId: 'a' },
      { kind: 'group', messageId: 'b', groupIndex: 1 },
      { kind: 'footer', messageId: 'b', actions: true },
    ])
    const address = { kind: 'group', segmentIndex: 0, groupIndex: 0 } as const
    expect(findScrollContentRow(grouped, 'b', address)).toBe(grouped[0])
    expect(findScrollContentRow(projected, 'b', address)).toBe(projected[0])
    const changed = message([thinking('first'), text(), thinking('last')])
    expect(rows(changed)[0].key).toBe(
      rows(message([thinking('first'), text()]))[0].key,
    )
    expect(
      rowKeysEqual(
        [rows(changed)[0]],
        [rows(message([thinking('first'), text()]))[0]],
      ),
    ).toBe(false)
  })
})

test('reveals the original tool row after opening its enclosing work block', () => {
  const msg = message([text(), thinking(), tool('shell', 'target'), text()])
  const record = meta([2, 2], 3)
  const folded = project(msg, new Set(), [], record)
  const parent = findToolRow(folded, msg, record, 'target')
  expect(parent?.kind).toBe('work')
  if (parent?.kind !== 'work') throw new Error('Expected enclosing work')
  const opened = project(msg, new Set([parent.work.id]), [], record)
  expect(findToolRow(opened, msg, record, 'target')).toMatchObject({
    kind: 'group',
    segmentIndex: 4,
    groupIndex: 0,
  })
})

test('inserting a text separator splits work without duplicate identities', () => {
  const resolveId = createWorkIdentity()
  const initial = message([tool('shell', 'a'), tool('shell', 'b')])
  const joined = buildWorkLayout(
    initial,
    undefined,
    segmentGroupsFor(initial, undefined),
    resolveId,
  )
  const changed = message([tool('shell', 'a'), text(), tool('shell', 'b')])
  const split = buildWorkLayout(
    changed,
    undefined,
    segmentGroupsFor(changed, undefined),
    resolveId,
  )
  expect(split.work).toHaveLength(2)
  expect(split.work[0].id).toBe(joined.work[0].id)
  expect(split.work[0].id).not.toBe(split.work[1].id)
})
