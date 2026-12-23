/// <reference types="bun-types" />
import {
  deleteMessageAttachment,
  deleteMessageParts,
  deleteWorkGroup,
  editMessage,
  editMessagePart,
} from '@cv/convex/model/chat'
import { messageFileKey } from '@cv/core/attachments'
import { transcriptPartKey } from '@cv/core/transcript-parts'
import { describe, expect, test } from 'bun:test'
import { lifecycleDatabase } from '~/tests/helpers/lifecycle-db'

type Row = Record<string, unknown> & { _id: string }

/** Fakes enough of the db for `requireMessageMutation` + segment writes. */
function mutationCtx(
  { message, segments }: { message: Row; segments: Row[] },
  userId = 'user_1',
) {
  const session = { _id: message.sessionId, ownerId: 'user_1', settings: {} }
  const patches: Array<{ id: string; patch: Record<string, unknown> }> = []
  const deletes: string[] = []
  const rows = [...segments]
  const byId = new Map<string, Row>([
    [message._id, message],
    [session._id as string, session as never],
    ['state_1', { _id: 'state_1', sessionId: session._id, stepCount: 0 }],
    ...rows.map((row) => [row._id, row] as const),
  ])

  const ctx = {
    userId,
    role: 'user',
    db: {
      get: async (id: string) => byId.get(id) ?? null,
      patch: async (id: string, patch: Record<string, unknown>) => {
        patches.push({ id, patch })
        const doc = byId.get(id)
        if (doc) Object.assign(doc, patch)
      },
      delete: async (id: string) => {
        deletes.push(id)
        byId.delete(id)
        const index = rows.findIndex((row) => row._id === id)
        if (index >= 0) rows.splice(index, 1)
      },
      query: (table: string) => {
        const captured: Record<string, unknown> = {}
        const q = {
          eq: (field: string, value: unknown) => {
            captured[field] = value
            return q
          },
        }
        const chain = {
          withIndex: (_index: string, fn?: (query: typeof q) => typeof q) => {
            fn?.(q)
            return chain
          },
          order: () => chain,
          first: async () => null, // no active stream
          unique: async () => {
            if (table === 'userSessions') {
              return { _id: 'member_1', role: 'owner' }
            }
            if (table === 'sessionState') return byId.get('state_1')
            if (table === 'messageContents') {
              return (
                rows.find(
                  (row) =>
                    row.messageId === captured.messageId &&
                    row.version === captured.version &&
                    row.segmentIndex === captured.segmentIndex,
                ) ?? null
              )
            }
            return null
          },
          collect: async () => {
            if (table === 'messageContents') {
              return rows.filter(
                (row) =>
                  row.messageId === captured.messageId &&
                  (captured.version === undefined ||
                    row.version === captured.version),
              )
            }
            return []
          },
        }
        return chain
      },
    },
    scheduler: { runAfter: async () => 'job_1' },
    storage: { delete: async () => {} },
  } as never

  return { ctx, patches, deletes, rows }
}

const text = (value: string) => ({ type: 'text', text: value })

function fixture() {
  const message: Row = {
    _id: 'm_1',
    sessionId: 'session_1',
    status: 'done',
    role: 'assistant',
    sender: { type: 'agent', id: 'agent_1' },
    selectedVersion: 1,
    versionCount: 1,
  }
  const segments: Row[] = [
    {
      _id: 'c_0',
      messageId: 'm_1',
      version: 1,
      segmentIndex: 0,
      parts: [text('a0'), text('a1')],
    },
    {
      _id: 'c_1',
      messageId: 'm_1',
      version: 1,
      segmentIndex: 1,
      parts: [text('b0'), text('b1')],
    },
  ]
  return { message, segments }
}

describe('deleteMessageParts', () => {
  test('removes addressed parts within their segments', async () => {
    const { ctx, rows } = mutationCtx(fixture())

    const deleted = await deleteMessageParts(ctx, {
      messageId: 'm_1' as never,
      addresses: [
        { segmentIndex: 0, partIndex: 1 },
        { segmentIndex: 1, partIndex: 0 },
      ],
    })

    expect(deleted).toBe(false)
    expect(rows.map((row) => row.parts)).toEqual([[text('a0')], [text('b1')]])
  })

  test('drops only the snapshots for removed memory calls', async () => {
    const data = fixture()
    const snapshots = [
      { callId: 'edit', text: 'Tea' },
      { callId: 'delete', text: 'Coffee' },
    ]
    data.segments[0].memorySnapshots = snapshots
    data.segments[0].parts = snapshots.map(({ callId }) => ({
      type: 'tool-update_memory',
      state: 'output-available',
      toolCallId: callId,
      output: 'memory-id',
    }))
    const { ctx, rows } = mutationCtx(data)
    await deleteMessageParts(ctx, {
      messageId: 'm_1' as never,
      addresses: [{ segmentIndex: 0, partIndex: 0 }],
    })
    expect(rows[0].memorySnapshots).toEqual([snapshots[1]])
  })

  test('expands `from` across all later parts and segments', async () => {
    const { ctx, rows, deletes } = mutationCtx(fixture())

    const deleted = await deleteMessageParts(ctx, {
      messageId: 'm_1' as never,
      addresses: [],
      from: { segmentIndex: 0, partIndex: 1 },
    })

    expect(deleted).toBe(false)
    // Segment 1 emptied entirely and its row is dropped (no renumbering)
    expect(deletes).toContain('c_1')
    expect(rows.map((row) => row._id)).toEqual(['c_0'])
    expect(rows[0].parts).toEqual([text('a0')])
  })

  test('an unmatched address preserves a marker-only message', async () => {
    const data = fixture()
    data.segments = [{ ...data.segments[0], parts: [{ type: 'step-start' }] }]
    const { ctx, deletes } = mutationCtx(data)
    const deleted = await deleteMessageParts(ctx, {
      messageId: 'm_1' as never,
      addresses: [{ segmentIndex: 0, partIndex: 1 }],
    })
    expect(deleted).toBe(false)
    expect(deletes).toBeEmpty()
  })

  test('deletes the whole message when nothing remains', async () => {
    const { ctx, deletes } = mutationCtx(fixture())

    const deleted = await deleteMessageParts(ctx, {
      messageId: 'm_1' as never,
      addresses: [],
      from: { segmentIndex: 0, partIndex: 0 },
    })

    expect(deleted).toBe(true)
    expect(deletes).toContain('m_1')
  })
})

test('work group deletion rejects a changed report before changing the source', async () => {
  const { message, segments } = fixture()
  const report = { ...message, _id: 'm_2' }
  const reportSegment = {
    ...segments[0],
    _id: 'c_2',
    messageId: report._id,
    parts: [text('Updated result')],
  }
  const { ctx, rows } = lifecycleDatabase({
    messages: [message, report],
    messageContents: [...segments, reportSegment],
    sessions: [{ _id: 'session_1', ownerId: 'user_1' }],
    userSessions: [
      {
        _id: 'member_1',
        userId: 'user_1',
        sessionId: 'session_1',
        role: 'owner',
      },
    ],
  })
  const ownerCtx = Object.assign(ctx, { userId: 'user_1', role: 'user' })
  const select = (partIndex: number, partCount: number, value: string) => ({
    addresses: [{ segmentIndex: 0, partIndex }],
    expected: { version: 1, partCount, keys: [transcriptPartKey(text(value))] },
  })
  await expect(
    deleteWorkGroup(ownerCtx, {
      selections: [
        { messageId: message._id as never, segments: [select(1, 2, 'a1')] },
        {
          messageId: report._id as never,
          segments: [select(0, 1, 'Old result')],
        },
      ],
    }),
  ).rejects.toThrow('Reopen the menu')
  expect(rows('messageContents').map(({ parts }) => parts)).toEqual([
    [text('a0'), text('a1')],
    [text('b0'), text('b1')],
    [text('Updated result')],
  ])
})

describe('deleteMessageAttachment', () => {
  const first = {
    type: 'file',
    url: 'attachment:a',
    attachmentId: 'a',
    filename: 'same.png',
  }
  const second = { ...first, url: 'attachment:b', attachmentId: 'b' }
  const caption = text('Keep this caption')
  const selection = {
    messageId: 'm_1' as never,
    address: { segmentIndex: 1, partIndex: 1 },
    expectedVersion: 1,
    expectedSegmentPartCount: 3,
    expectedFileKey: messageFileKey(second)!,
  }

  function withAttachments() {
    const { message, segments } = fixture()
    message.sender = { type: 'user', id: 'user_1' }
    segments[1].parts = [first, second, caption]
    return { message, segments }
  }

  test('removes only the selected occurrence and releases its unused storage', async () => {
    const { message, segments } = withAttachments()
    const { ctx, rows, deletedStorage } = lifecycleDatabase({
      messages: [message],
      messageContents: segments,
      sessions: [{ _id: 'session_1', ownerId: 'user_1' }],
      userSessions: [
        {
          _id: 'member_1',
          userId: 'user_1',
          sessionId: 'session_1',
          role: 'owner',
        },
      ],
      attachments: [
        { _id: 'a', messageId: message._id, fileId: 'file_a' },
        { _id: 'b', messageId: message._id, fileId: 'file_b' },
      ],
      attachmentFiles: [
        { _id: 'file_a', storageId: 'blob_a' },
        { _id: 'file_b', storageId: 'blob_b' },
      ],
    })
    const ownerCtx = Object.assign(ctx, { userId: 'user_1', role: 'user' })

    expect(await deleteMessageAttachment(ownerCtx, selection)).toBe(false)
    expect(rows('messageContents')[0].parts).toEqual([text('a0'), text('a1')])
    expect(rows('messageContents')[1].parts).toEqual([first, caption])
    expect(rows('attachments').map((row) => row._id)).toEqual(['a'])
    expect(deletedStorage).toEqual(['blob_b'])
  })

  test('deletes the message when only the selected file and empty markers remain', async () => {
    const { message, segments } = withAttachments()
    segments[0].parts = [{ type: 'step-start' }]
    segments[1].parts = [text(' '), second]
    const { ctx, deletes } = mutationCtx({ message, segments })

    expect(
      await deleteMessageAttachment(ctx, {
        ...selection,
        expectedSegmentPartCount: 2,
      }),
    ).toBe(true)
    expect(deletes).toContain(message._id)
  })

  test.each([
    { expectedVersion: 2 },
    { expectedSegmentPartCount: 4 },
    { expectedFileKey: messageFileKey(first)! },
  ])(
    'rejects a stale selection without changing the message (%o)',
    async (overrides) => {
      const { ctx, rows, deletes, patches } = mutationCtx(withAttachments())

      await expect(
        deleteMessageAttachment(ctx, { ...selection, ...overrides }),
      ).rejects.toThrow('Reopen the menu')
      expect(rows[1].parts).toEqual([first, second, caption])
      expect(deletes).toHaveLength(0)
      expect(patches).toHaveLength(0)
    },
  )

  test('rejects an eligible session member deleting another user’s attachment', async () => {
    const { ctx, rows } = mutationCtx(withAttachments(), 'another_user')

    await expect(deleteMessageAttachment(ctx, selection)).rejects.toThrow(
      'Forbidden',
    )
    expect(rows[1].parts).toEqual([first, second, caption])
  })
})

describe('editMessagePart', () => {
  test('edits a part in a later segment without touching others', async () => {
    const { ctx, rows } = mutationCtx(fixture())

    await editMessagePart(ctx, {
      messageId: 'm_1' as never,
      segmentIndex: 1,
      partIndex: 1,
      text: 'edited',
    })

    expect(rows[0].parts).toEqual([text('a0'), text('a1')])
    expect(rows[1].parts).toEqual([text('b0'), text('edited')])
  })

  test('rejects an address pointing at a missing segment', async () => {
    const { ctx } = mutationCtx(fixture())

    expect(
      editMessagePart(ctx, {
        messageId: 'm_1' as never,
        segmentIndex: 5,
        partIndex: 0,
        text: 'nope',
      }),
    ).rejects.toThrow()
  })

  test('removes a cleared block and keeps content in another segment', async () => {
    const data = fixture()
    data.segments[0].parts = [{ type: 'file', url: 'attachment:a' }]
    data.segments[1].parts = [text('Caption')]
    const { ctx, rows, deletes } = mutationCtx(data)

    const deleted = await editMessagePart(ctx, {
      messageId: 'm_1' as never,
      segmentIndex: 1,
      partIndex: 0,
      text: '\n ',
    })

    expect(deleted).toBe(false)
    expect(deletes).toEqual(['c_1'])
    expect(rows).toEqual([data.segments[0]])
  })

  test('deletes the message when clearing its final content block', async () => {
    const data = fixture()
    data.segments[0].parts = [{ type: 'step-start' }]
    data.segments[1].parts = [text('Final block')]
    const { ctx, rows, deletes } = mutationCtx(data)

    const deleted = await editMessagePart(ctx, {
      messageId: 'm_1' as never,
      segmentIndex: 1,
      partIndex: 0,
      text: '',
    })

    expect(deleted).toBe(true)
    expect(rows).toBeEmpty()
    expect(deletes).toContain('m_1')
  })
})

test('saving a blank message deletes it and all its versions', async () => {
  const data = fixture()
  data.message.versionCount = 2
  data.segments.push({ ...data.segments[0], _id: 'c_old', version: 2 })
  const { ctx, rows, deletes } = mutationCtx(data)

  const deleted = await editMessage(ctx, {
    messageId: 'm_1' as never,
    content: ' \n\t ',
  })

  expect(deleted).toBe(true)
  expect(rows).toBeEmpty()
  expect(deletes).toContain('m_1')
})

test('a blank edit still requires permission to change the message', async () => {
  const data = fixture()
  data.message.sender = { type: 'user', id: 'user_1' }
  const { ctx, deletes } = mutationCtx(data, 'another_user')

  await expect(
    editMessage(ctx, { messageId: 'm_1' as never, content: '' }),
  ).rejects.toThrow('Forbidden')
  expect(deletes).toBeEmpty()
})

describe('removing a reply quote while editing', () => {
  const messageId = 'm_1' as never

  function withQuote() {
    const { message, segments } = fixture()
    message.sender = { type: 'user', id: 'user_1' }
    message.contextEligible = true
    message.replyTo = {
      target: { id: 'original', creationTime: 1 },
      sender: { type: 'agent', id: 'agent_1' },
      senderName: 'Agent',
      text: 'Original message',
    }
    segments[1].parts = [
      { type: 'file', url: 'attachment:a', attachmentId: 'a' },
      text('Keep  **this** formatting'),
    ]
    return { message, segments }
  }

  test('a quote-only edit preserves all content and invalidates history once', async () => {
    const { message, segments } = withQuote()
    const originalSegments = structuredClone(segments)
    const { ctx, patches, rows } = mutationCtx({ message, segments })

    await editMessage(ctx, { messageId, removeReplyQuote: true })
    await editMessage(ctx, { messageId, removeReplyQuote: true })

    expect(message.replyTo).toBeUndefined()
    expect(rows).toEqual(originalSegments)
    expect(patches).toEqual([
      { id: messageId, patch: { replyTo: undefined } },
      { id: 'state_1', patch: { completedHistoryRevision: 1 } },
    ])
  })

  test('can save a block edit and remove the quote in the same mutation', async () => {
    const data = withQuote()
    const { ctx, patches, rows } = mutationCtx(data)

    await editMessagePart(ctx, {
      messageId,
      segmentIndex: 1,
      partIndex: 1,
      text: 'Edited caption',
      removeReplyQuote: true,
    })

    expect(data.message.replyTo).toBeUndefined()
    expect(rows[0].parts).toEqual([text('a0'), text('a1')])
    expect(rows[1].parts).toEqual([
      { type: 'file', url: 'attachment:a', attachmentId: 'a' },
      text('Edited caption'),
    ])
    expect(patches.filter(({ id }) => id === 'state_1')).toEqual([
      { id: 'state_1', patch: { completedHistoryRevision: 1 } },
    ])
  })

  test('requires the same permission as a text edit', async () => {
    const data = withQuote()
    const { ctx, patches } = mutationCtx(data, 'another_user')

    await expect(
      editMessage(ctx, { messageId, removeReplyQuote: true }),
    ).rejects.toThrow('Forbidden')
    expect(data.message.replyTo).toBeDefined()
    expect(patches).toHaveLength(0)
  })
})
