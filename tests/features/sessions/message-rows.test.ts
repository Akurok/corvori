/// <reference types="bun-types" />
import { buildRows, findToolRow } from '@/lib/chat'
import { findPartRow } from '@/lib/chat/rows'
import type { MessageRecord } from '@/lib/chat/types'
import type { Id } from '@cv/convex/_generated/dataModel'
import type { UIMessage } from 'ai'
import { describe, expect, test } from 'bun:test'

const textPart = { type: 'text', text: 'hi' } as UIMessage['parts'][number]
const stepPart = { type: 'step-start' } as UIMessage['parts'][number]

function message(parts: UIMessage['parts']): UIMessage {
  return {
    id: 'message-1',
    role: 'assistant',
    parts,
  }
}

describe('message rows', () => {
  test('keeps system headers separate from user messages by the same sender', () => {
    const rows = buildRows(
      ['user', 'system'],
      (id) => ({
        id,
        role: id === 'user' ? 'user' : 'system',
        parts: [textPart],
      }),
      () =>
        ({
          sender: { type: 'user', id: 'user_1' },
        }) as unknown as MessageRecord,
      () => undefined,
      { groupBySender: true },
    )
    expect(
      rows.filter((row) => row.kind === 'header').map((row) => row.messageId),
    ).toEqual(['user', 'system'])
  })

  test('renders a header for visible typed system messages', () => {
    const rows = buildRows(
      ['system'],
      () => ({ id: 'system', role: 'system', parts: [textPart] }),
      () => ({ type: 'note' }) as unknown as MessageRecord,
    )
    expect(rows[0]).toMatchObject({ kind: 'header', messageId: 'system' })
  })

  test('renders a join notice as a divider that breaks sender grouping', () => {
    const records: Record<string, object> = {
      before: { sender: { type: 'agent', id: 'agent_1' } },
      joined: {
        sender: { type: 'user', id: 'user_2' },
        type: 'presence',
        hidden: true,
      },
      after: { sender: { type: 'agent', id: 'agent_1' } },
    }
    const rows = buildRows(
      ['before', 'joined', 'after'],
      (id) => ({
        id,
        role: id === 'joined' ? 'system' : 'assistant',
        parts: [textPart],
      }),
      (id) => records[id] as MessageRecord,
      () => undefined,
      { groupBySender: true },
    )

    expect(rows.find((row) => row.messageId === 'joined')).toMatchObject({
      kind: 'presence',
    })
    expect(
      rows.filter((row) => row.kind === 'header').map((row) => row.messageId),
    ).toEqual(['before', 'after'])
  })

  test('places a quote row above a reply, with or without a header', () => {
    const records: Record<string, object> = {
      first: { sender: { type: 'user', id: 'user_1' } },
      reply: {
        sender: { type: 'user', id: 'user_1' },
        replyTo: { sender: { type: 'agent', id: 'agent_1' }, text: 'quoted' },
      },
    }
    const kinds = (groupBySender: boolean) =>
      buildRows(
        ['first', 'reply'],
        (id) => ({ id, role: 'user', parts: [textPart] }),
        (id) => records[id] as MessageRecord,
        () => undefined,
        { groupBySender },
      )
        .filter((row) => row.messageId === 'reply')
        .map((row) => row.kind)

    expect(kinds(false)).toEqual(['header', 'reply', 'group', 'footer'])
    expect(kinds(true)).toEqual(['reply', 'group', 'footer'])
  })

  test('skips non-renderable step boundary parts', () => {
    const rows = buildRows(
      ['message-1'],
      () => message([textPart, stepPart, textPart]),
      () => undefined,
    )

    expect(rows).toEqual([
      {
        kind: 'header',
        key: 'h:message-1',
        messageId: 'message-1',
        reasoning: undefined,
      },
      {
        kind: 'group',
        key: 'g:message-1:s0:text:0',
        messageId: 'message-1',
        segmentIndex: 0,
        groupIndex: 0,
      },
      {
        kind: 'group',
        key: 'g:message-1:s0:text:2',
        messageId: 'message-1',
        segmentIndex: 0,
        groupIndex: 2,
      },
    ])
  })

  test('omits the footer row when it would render nothing', () => {
    const rows = buildRows(
      ['message-1'],
      () => message([textPart]),
      () => undefined,
    )

    expect(rows.some((row) => row.kind === 'footer')).toBe(false)
  })

  test.each([
    ['a duration', () => undefined, () => ({ duration: 1200 })],
    [
      'an error',
      () => ({ metadata: { error: 'boom' } }) as unknown as MessageRecord,
      () => undefined,
    ],
    [
      'multiple versions',
      () => ({ versionCount: 2 }) as unknown as MessageRecord,
      () => undefined,
    ],
  ])('keeps the footer row for %s', (_label, meta, partMeta) => {
    const rows = buildRows(
      ['message-1'],
      () => message([textPart]),
      meta,
      partMeta,
    )

    expect(rows.map((row) => row.key)).toContain('f:message-1')
  })

  test('a completed user shell renders its tool row without a duration footer', () => {
    const shellPart = {
      type: 'tool-shell',
      toolCallId: 'call-1',
      state: 'output-available',
      input: { cmd: 'ls -la' },
      output: 'index.html',
    } as unknown as UIMessage['parts'][number]

    const rows = buildRows(
      ['message-1'],
      () => ({ ...message([shellPart]), role: 'user' }),
      () => ({ sender: { type: 'user', id: 'user_1' } }) as MessageRecord,
      () => ({ duration: 1200 }),
    )

    expect(rows.map((row) => row.key)).toEqual([
      'h:message-1',
      'g:message-1:s0:tool:call-1',
      'f:message-1',
    ])
    const footer = rows.at(-1)
    expect(footer).toMatchObject({ kind: 'footer', actions: true })
    expect(footer?.kind === 'footer' ? footer.duration : null).toBeUndefined()
  })

  test('a headerless message with nothing to render keeps its footer row', () => {
    // Grouped, so no header stands in for it — every message must keep at
    // least one row or seek/reveal can no longer address it
    const sender = {
      sender: { type: 'agent', id: 'agent_1' },
      versionCount: 1,
    } as unknown as MessageRecord

    const rows = buildRows(
      ['message-1', 'message-2'],
      (id) => ({ ...message([stepPart]), id }),
      () => sender,
      () => undefined,
      { groupBySender: true },
    )

    expect(rows.map((row) => row.key)).toEqual([
      'h:message-1',
      'f:message-2:grp',
    ])
  })
})

describe('segment rows', () => {
  const part = (text: string) => ({ type: 'text', text }) as UIMessage['parts'][number]

  const meta = (
    segments: Array<{ index: number; partCount: number }>,
    hasOlderSegments = false,
  ) =>
    ({
      sender: { type: 'agent', id: 'agent_1' },
      selectedVersion: 1,
      versionCount: 1,
      segments,
      hasOlderSegments,
      hasNewerSegments: false,
    }) as unknown as MessageRecord

  test('keys group rows per segment with intra-segment indices', () => {
    const rows = buildRows(
      ['message-1'],
      () => message([part('a'), part('b'), part('c')]),
      () =>
        meta([
          { index: 0, partCount: 2 },
          { index: 1, partCount: 1 },
        ]),
    )

    expect(rows.map((row) => row.key)).toEqual([
      'h:message-1',
      'g:message-1:s0:text:0',
      'g:message-1:s0:text:1',
      'g:message-1:s1:text:0',
      'f:message-1',
    ])
  })

  test('prepending older segments never changes existing keys', () => {
    // Only segments 2..3 loaded (older ones paged out)
    const before = buildRows(
      ['message-1'],
      () => message([part('c'), part('d')]),
      () =>
        meta(
          [
            { index: 2, partCount: 1 },
            { index: 3, partCount: 1 },
          ],
          true,
        ),
    )

    // Older segments 0..1 load in
    const after = buildRows(
      ['message-1'],
      () => message([part('a'), part('b'), part('c'), part('d')]),
      () =>
        meta([
          { index: 0, partCount: 1 },
          { index: 1, partCount: 1 },
          { index: 2, partCount: 1 },
          { index: 3, partCount: 1 },
        ]),
    )

    // The header stays pinned at the top of the turn in both states
    const [beforeHeader, ...beforeKeys] = before.map((row) => row.key)
    const afterKeys = after.map((row) => row.key)
    expect(afterKeys[0]).toBe(beforeHeader)
    // The previously loaded rows keep their identity (heights survive)
    expect(afterKeys.slice(-beforeKeys.length)).toEqual(beforeKeys)
  })

  test('the header displays latest loaded reasoning even for a partial turn', () => {
    const reasoning = {
      type: 'reasoning',
      text: 'thinking',
    } as UIMessage['parts'][number]
    const named = (hasOlder: boolean) =>
      ({
        ...meta([{ index: hasOlder ? 1 : 0, partCount: 2 }], hasOlder),
        senderName: 'Agent',
      }) as unknown as MessageRecord

    const complete = buildRows(
      ['message-1'],
      () => message([reasoning, part('answer')]),
      () => named(false),
    )
    expect(complete[0]).toMatchObject({
      kind: 'header',
      key: 'h:message-1',
      reasoning: [{ messageId: 'message-1', segmentIndex: 0, groupIndex: 0 }],
    })

    const partial = buildRows(
      ['message-1'],
      () => message([reasoning, part('answer')]),
      () => named(true),
    )
    // Keep the source address without creating a summary for the lone thought.
    expect(partial[0]).toMatchObject({
      kind: 'header',
      key: 'h:message-1',
      reasoning: [{ messageId: 'message-1', segmentIndex: 1, groupIndex: 0 }],
    })
    const address = { segmentIndex: 1, partIndex: 0 }
    const source = message([reasoning, part('answer')])
    expect(findPartRow(partial, source, named(true), address)).toBe(partial[0])
    expect(partial.slice(1)).toMatchObject([
      { kind: 'group', segmentIndex: 1, groupIndex: 1 },
      { kind: 'footer', messageId: 'message-1', actions: true },
    ])
  })
})

describe('sender grouping', () => {
  const agentMeta = {
    sender: { type: 'agent', id: 'agent_1' },
    senderName: 'Agent',
    selectedVersion: 1,
    versionCount: 1,
  } as unknown as MessageRecord
  const otherAgentMeta = {
    ...agentMeta,
    sender: { type: 'agent', id: 'agent_2' },
  } as unknown as MessageRecord
  const summaryMeta = {
    ...agentMeta,
    type: 'summary',
  } as unknown as MessageRecord

  const getMessage = (id: string): UIMessage => ({
    id,
    role: 'assistant',
    parts: [textPart],
  })

  function rowsFor(
    metaById: Record<string, MessageRecord>,
    groupBySender: boolean,
  ) {
    return buildRows(
      Object.keys(metaById),
      getMessage,
      (id) => metaById[id],
      () => ({ duration: 1 }),
      { groupBySender },
    )
  }

  test('shares a header and total duration across consecutive same-sender messages', () => {
    const rows = rowsFor(
      { 'message-1': agentMeta, 'message-2': agentMeta },
      true,
    )

    expect(rows.map((row) => row.key)).toEqual([
      'h:message-1',
      'g:message-1:s0:text:0',
      'g:message-2:s0:text:0:grp',
      'f:message-2',
    ])
    expect(rows[2]).toMatchObject({ grouped: true })
    expect(rows.at(-1)).toMatchObject({ duration: 2 })
  })

  test('keeps the header on a reply that used recalled memories', () => {
    const withRecall: MessageRecord = {
      ...agentMeta,
      metadata: {
        recalledMemories: [{
          id: 'memory' as Id<'agentMemories'>,
          text: 'An excerpt',
          revision: 1,
        }],
      },
    }
    const rows = rowsFor({ first: agentMeta, recalled: withRecall }, true)

    expect(rows.filter((row) => row.kind === 'header').map((row) => row.messageId))
      .toEqual(['first', 'recalled'])
    expect(rows.filter((row) => row.kind === 'footer').map((row) => row.duration))
      .toEqual([1, 1])
  })

  test('reserves the group footer while a continuation runs across a hidden note', () => {
    const ids = ['message-1', 'note', 'message-2']
    const getMetadata = (id: string) =>
      id === 'note'
        ? { ...agentMeta, type: 'mode' as const, hidden: true }
        : agentMeta
    const getPartMetadata = (id: string) => ({
      duration: id === 'message-1' ? 8300 : id === 'message-2' ? 2000 : 0,
    })
    const rowsAt = (status: 'processing' | 'done') =>
      buildRows(
        ids,
        (id) => ({
          ...getMessage(id),
          status: id === 'message-2' ? status : 'done',
        }),
        getMetadata,
        getPartMetadata,
        { groupBySender: true },
      )

    const footer = {
      kind: 'footer' as const,
      key: 'f:message-2',
      messageId: 'message-2',
      senderGroupId: 'message-1',
      duration: 10300,
      actions: true,
    }
    expect(rowsAt('processing').filter((row) => row.kind === 'footer'))
      .toEqual([{ ...footer, pending: true }])
    expect(rowsAt('done').filter((row) => row.kind === 'footer'))
      .toEqual([footer])
  })

  test('preserves message-specific footer controls inside a group', () => {
    const rows = rowsFor(
      {
        'message-1': { ...agentMeta, versionCount: 2 },
        'message-2': agentMeta,
      },
      true,
    )

    expect(rows.filter((row) => row.kind === 'footer')).toEqual([
      { kind: 'footer', key: 'f:message-1', messageId: 'message-1' },
      {
        kind: 'footer',
        key: 'f:message-2',
        messageId: 'message-2',
        senderGroupId: 'message-1',
        duration: 2,
        actions: true,
      },
    ])
  })

  test('keeps headers when the option is off', () => {
    const rows = rowsFor(
      { 'message-1': agentMeta, 'message-2': agentMeta },
      false,
    )

    expect(rows.map((row) => row.key)).toEqual([
      'h:message-1',
      'g:message-1:s0:text:0',
      'f:message-1',
      'h:message-2',
      'g:message-2:s0:text:0',
      'f:message-2',
    ])
    // Keys differ between the on/off states so `rowKeysEqual` catches toggles
    expect(rows.every((row) => !row.key.endsWith(':grp'))).toBe(true)
    expect(
      rows.filter((row) => row.kind === 'footer').map((row) => row.duration),
    ).toEqual([1, 1])
  })

  test('a nameless sender still gets a header', () => {
    const namelessMeta = {
      ...agentMeta,
      senderName: undefined,
    } as unknown as MessageRecord

    const rows = rowsFor({ 'message-1': namelessMeta }, false)

    expect(rows.map((row) => row.key)).toContain('h:message-1')
  })

  test('groups an unnamed sender with the fallback display name', () => {
    const unnamed = { ...agentMeta, senderName: null } as MessageRecord
    const explicitFallback = {
      ...agentMeta,
      senderName: 'Anonymous',
    } as MessageRecord

    const rows = rowsFor(
      { 'message-1': unnamed, 'message-2': explicitFallback },
      true,
    )

    expect(rows.map((row) => row.key)).not.toContain('h:message-2')
  })

  test('a sender change breaks the group', () => {
    const rows = rowsFor(
      { 'message-1': agentMeta, 'message-2': otherAgentMeta },
      true,
    )

    expect(rows.map((row) => row.key)).toContain('h:message-2')
    expect(
      rows.filter((row) => row.kind === 'footer').map((row) => row.duration),
    ).toEqual([1, 1])
  })

  test('trailing hidden note folds into the preceding message footer', () => {
    const hiddenMeta = {
      ...agentMeta,
      hidden: true,
    } as unknown as MessageRecord

    const rows = rowsFor(
      { 'message-1': agentMeta, 'message-2': hiddenMeta },
      false,
    )

    expect(rows.filter((row) => row.messageId === 'message-2')).toEqual([])
    expect(rows.find((row) => row.kind === 'footer')).toMatchObject({
      messageId: 'message-1',
      notes: {
        key: 'notes:message-2',
        messageIds: ['message-2'],
      },
    })
  })

  test('grouping stays stable across a hidden chip', () => {
    const hiddenMeta = {
      ...agentMeta,
      hidden: true,
    } as unknown as MessageRecord

    const rows = rowsFor(
      {
        'message-1': agentMeta,
        'message-2': hiddenMeta,
        'message-3': agentMeta,
      },
      true,
    )

    // The message after the chip still folds into the sender group
    expect(rows.map((row) => row.key)).not.toContain('h:message-3')
    expect(rows.some((row) => row.key.endsWith(':grp'))).toBe(true)
    expect(rows.find((row) => row.kind === 'hidden')).toMatchObject({
      placement: 'inline',
    })
  })

  test('a context reset is a separate row and breaks sender grouping', () => {
    const resetMeta = {
      ...agentMeta,
      hidden: true,
      type: 'contextReset',
    } as unknown as MessageRecord
    const rows = rowsFor(
      {
        'message-1': agentMeta,
        'message-2': resetMeta,
        'message-3': agentMeta,
      },
      true,
    )

    expect(rows.filter((row) => row.messageId === 'message-2')).toEqual([
      { kind: 'context-reset', key: 'reset:message-2', messageId: 'message-2' },
    ])
    expect(rows.map((row) => row.key)).toContain('h:message-3')
  })

  test('a summary breaks the group on both sides without adding a footer', () => {
    const rows = rowsFor(
      {
        'message-1': agentMeta,
        'message-2': summaryMeta,
        'message-3': agentMeta,
      },
      true,
    )

    // The summary itself never groups, and the message after it starts fresh
    expect(rows.map((row) => row.key)).toContain('h:message-3')
    expect(rows.some((row) => row.key.endsWith(':grp'))).toBe(false)
    expect(rows.filter((row) => row.kind === 'footer')).toMatchObject([
      { messageId: 'message-1', duration: 1 },
      { messageId: 'message-3', duration: 1 },
    ])
  })
})

describe('tool rows', () => {
  const shell = (id: string) =>
    ({
      type: 'tool-shell',
      toolCallId: id,
      state: 'output-available',
      input: { cmd: `echo ${id}` },
    }) as unknown as UIMessage['parts'][number]

  const meta = (segments: Array<{ index: number; partCount: number }>) =>
    ({
      sender: { type: 'agent', id: 'agent_1' },
      selectedVersion: 1,
      versionCount: 1,
      segments,
      hasOlderSegments: segments[0]?.index !== 0,
      hasNewerSegments: false,
    }) as unknown as MessageRecord

  function locate(
    parts: UIMessage['parts'],
    record: MessageRecord | undefined,
    toolCallId: string,
  ) {
    const target = message(parts)
    const rows = buildRows(
      ['message-1'],
      () => target,
      () => record,
    )
    return findToolRow(rows, target, record, toolCallId)
  }

  const read = (toolCallId: string) =>
    ({
      type: 'tool-read_file',
      toolCallId,
      state: 'output-available',
      input: { path: `${toolCallId}.ts` },
      output: '',
    }) as unknown as UIMessage['parts'][number]

  test('consecutive shell calls and reads each resolve to their own row', () => {
    const shells = [shell('call-1'), shell('call-2')]
    expect(locate(shells, undefined, 'call-1')?.key).toBe(
      'g:message-1:s0:tool:call-1',
    )
    expect(locate(shells, undefined, 'call-2')?.key).toBe(
      'g:message-1:s0:tool:call-2',
    )

    const reads = [read('read-1'), read('read-2')]
    expect(locate(reads, undefined, 'read-1')?.key).toBe(
      'g:message-1:s0:tool:read-1',
    )
    expect(locate(reads, undefined, 'read-2')?.key).toBe(
      'g:message-1:s0:tool:read-2',
    )
  })

  test('a call resolves to the row of its own segment', () => {
    const parts = [textPart, shell('call-1'), shell('call-2')]
    const record = meta([
      { index: 0, partCount: 2 },
      { index: 1, partCount: 1 },
    ])

    // The segment break splits the run, so the second call rows on its own
    expect(locate(parts, record, 'call-2')).toMatchObject({
      key: 'g:message-1:s1:tool:call-2',
      segmentIndex: 1,
      groupIndex: 0,
    })
  })

  test('a call in an unloaded segment has no row', () => {
    const parts = [shell('call-2')]
    const record = meta([{ index: 1, partCount: 1 }])

    expect(locate(parts, record, 'call-1')).toBeUndefined()
  })
})
