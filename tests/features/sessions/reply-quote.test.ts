/// <reference types="bun-types" />
import { createMessageStore } from '@/lib/chat/message-store'
import { replyTargetFor } from '@/lib/chat/reply-target-store'
import { buildRows, findPartRow } from '@/lib/chat/rows'
import type { MessageRecord } from '@/lib/chat/types'
import type { Doc, Id } from '@cv/convex/_generated/dataModel'
import { replaceReplyQuotes } from '@cv/convex/model/chat/quoteLinks'
import { forgetQuotedMessage, getReplyAttachment, quoteMessage, remapReplyQuote, resolveReplyQuotes } from '@cv/convex/model/chat/replies'
import { clipReplyQuote, MAX_REPLY_REFERENCES, quotableText, REPLY_QUOTE_MAX_CHARS, REPLY_SELECTION_MAX_CHARS, replyQuoteFields, replyQuotesFor } from '@cv/core/reply-quote'
import { describe, expect, test } from 'bun:test'
import { lifecycleDatabase } from '~/tests/helpers/lifecycle-db'
import { entry, syncPage } from '~/tests/helpers/older-pages'

const SESSION = 'session_1' as Id<'sessions'>
const sender = { type: 'user', id: 'user_1' }

const text = (value: string) => ({ type: 'text' as const, text: value })
const tool = { type: 'tool-shell', toolCallId: 'call_1' }
const file = {
  type: 'file' as const,
  mediaType: 'image/png',
  url: '/image.png',
}

test.each([1, 2])('reconciles optimistic removal of %d quotes while newer messages arrive', (count) => {
  const store = createMessageStore()
  const reply = entry(1, [text('Reply body')])
  const id = reply.message.id
  const quotes = Array.from({ length: count }, (_, i) => ({
    text: `Quoted text ${i}`,
    sender: reply.record.sender,
    senderName: null,
  }))
  Object.assign(reply.record, replyQuoteFields(quotes))
  const overlap = entry(2, [text('Still loaded')])
  const live = { isAtLiveTail: true }
  const replyRow = () => store.getRows().find((row) => row.kind === 'reply')
  syncPage(store, [reply, overlap], live)
  expect(replyRow()?.messageId).toBe(id)

  const rejectRemoval = store.beginReplyQuoteRemoval(id)
  syncPage(store, [reply, overlap, entry(3, [text('New message')])], live)
  expect(store.getMessage(id)).toEqual(reply.message)
  expect(replyRow()).toBeUndefined()

  rejectRemoval(false)
  expect(replyRow()?.messageId).toBe(id)
  expect(replyQuotesFor(store.getMessageMetadata(id))).toEqual(quotes)

  const confirmRemoval = store.beginReplyQuoteRemoval(id)
  confirmRemoval(true)
  expect(replyRow()).toBeUndefined()
  expect(replyQuotesFor(store.getMessageMetadata(id))).toHaveLength(0)
  expect(store.getMessage(id)).toEqual(reply.message)
})

describe('quotableText', () => {
  test('quotes an agent turn by its final answer', () => {
    const parts = [text('Looking into it.'), tool, text(' Fixed the bug. ')]

    expect(quotableText(parts, true)).toBe('Fixed the bug.')
  })

  test('quotes other messages from their start', () => {
    const parts = [{ type: 'file' }, text('First'), text('Second')]

    expect(quotableText(parts, false)).toBe('First\n\nSecond')
  })

  test('is empty for a message without text', () => {
    expect(quotableText([{ type: 'file' }, text('  ')], false)).toBe('')
  })
})

describe('clipReplyQuote', () => {
  test('keeps a long excerpt within the limit without splitting an emoji', () => {
    const long = `${'a'.repeat(REPLY_QUOTE_MAX_CHARS - 2)}😀 tail`
    const clipped = clipReplyQuote(long)

    expect(clipped.length).toBeLessThanOrEqual(REPLY_QUOTE_MAX_CHARS)
    expect(clipped.endsWith('a…')).toBe(true)
  })
})

describe('reply block selection', () => {
  const step = { type: 'step-start' as const }
  const read = (toolCallId: string) => ({
    type: 'tool-read_file' as const,
    toolCallId,
    state: 'output-available' as const,
    input: { path: `${toolCallId}.ts` },
    output: 'export {}',
  })
  const firstParts = [
    text('First step'),
    step,
    read('call_1'),
    read('call_2'),
    text('Second step'),
    text('End of **this** segment'),
  ]
  const lastParts = [text('Final answer')]
  const messageId = 'message_1' as Id<'messages'>
  const message = {
    id: messageId,
    role: 'assistant' as const,
    parts: [...firstParts, ...lastParts],
  }
  const record = {
    _creationTime: 1,
    sender: { type: 'agent', id: 'agent_1' },
    position: '0',
    selectedVersion: 2,
    versionCount: 2,
    segments: [
      { index: 3, partCount: firstParts.length, sizeBytes: 1 },
      { index: 7, partCount: lastParts.length, sizeBytes: 1 },
    ],
  } as MessageRecord

  function database() {
    return lifecycleDatabase({
      messages: [
        {
          _id: messageId,
          _creationTime: 1,
          sessionId: SESSION,
          sender: record.sender,
          role: message.role,
          status: 'done',
          selectedVersion: 2,
        },
      ],
      messageContents: [
        {
          _id: 'old',
          messageId,
          version: 1,
          segmentIndex: 3,
          parts: [text('Old answer')],
        },
        {
          _id: 'first',
          messageId,
          version: 2,
          segmentIndex: 3,
          parts: firstParts,
        },
        {
          _id: 'last',
          messageId,
          version: 2,
          segmentIndex: 7,
          parts: lastParts,
        },
      ],
    })
  }

  const highlighted = {
    version: 2,
    excerpts: [
      { part: { segmentIndex: 3, partIndex: 5 }, text: 'this segment' },
      { part: { segmentIndex: 7, partIndex: 0 }, text: 'Final' },
    ],
  }

  test('verifies rendered selections across segments and links the first block', async () => {
    const { ctx } = database()
    const quote = await quoteMessage(ctx, SESSION, messageId, undefined, highlighted)

    expect(quote).toMatchObject({
      sender: record.sender,
      target: { id: messageId, part: highlighted.excerpts[0].part },
      text: 'this segment\n\nFinal',
      plainText: true,
    })
  })

  test('clips a verified selection and rejects oversized input', async () => {
    const { ctx, rows } = database()
    const value = `${'a'.repeat(REPLY_QUOTE_MAX_CHARS - 2)}😀 tail`
    rows('messageContents').find((row) => row._id === 'last')!.parts = [text(value)]
    const part = highlighted.excerpts[1].part
    const quote = (excerpt: string) => quoteMessage(ctx, SESSION, messageId, undefined, {
      version: 2,
      excerpts: [{ part, text: excerpt }],
    })

    const clipped = await quote(value.slice(0, REPLY_SELECTION_MAX_CHARS))
    expect(clipped.text).toBe(clipReplyQuote(value))
    await expect(quote(value)).rejects.toThrow('Invalid quoted selection')
  })

  test('rejects stale, mismatched and out-of-order selections', async () => {
    const { ctx } = database()
    const selections = [
      { ...highlighted, version: 1 },
      { ...highlighted, excerpts: [{ ...highlighted.excerpts[0], text: 'Fabricated' }] },
      { ...highlighted, excerpts: [...highlighted.excerpts].reverse() },
    ]
    for (const selection of selections) {
      await expect(quoteMessage(ctx, SESSION, messageId, undefined, selection)).rejects
        .toThrow()
    }
  })

  test('validates every reference and keeps selection and reply order', async () => {
    const { ctx, rows } = database()
    const secondId = 'second' as Id<'messages'>
    rows('messages').push({ ...rows('messages')[0], _id: secondId, role: 'user' })
    rows('messageContents').push({
      _id: 'second_part', messageId: secondId, version: 2, segmentIndex: 0,
      parts: [text('Another message')],
    })
    const references = [
      { messageId, selection: highlighted },
      { messageId: secondId, part: { segmentIndex: 0, partIndex: 0 } },
    ]
    const args = { sessionId: SESSION, content: 'Body' }
    const quotes = await resolveReplyQuotes(ctx, { ...args, replyReferences: references })
    expect(quotes.map(({ text }) => text)).toEqual(['this segment\n\nFinal', 'Another message'])
    rows('messages')[1].sessionId = 'different_session'
    await expect(resolveReplyQuotes(ctx, {
      ...args,
      replyReferences: [references[0], { messageId: secondId }],
    })).rejects.toThrow('Quoted message not found')
    await expect(resolveReplyQuotes(ctx, {
      ...args,
      replyReferences: Array.from({ length: MAX_REPLY_REFERENCES + 1 }, () => references[1]),
    })).rejects.toThrow(`up to ${MAX_REPLY_REFERENCES}`)
  })

  test('rejects highlighted text in an unsettled message or unevaluated part', async () => {
    const { ctx, rows } = database()
    const selection = {
      version: 2,
      excerpts: [{ ...highlighted.excerpts[1], text: 'Private expression' }],
    }
    rows('messageContents').find((row) => row._id === 'last')!.parts = [
      text('Private expression ${{ 1 + 1 }}'),
    ]
    const quote = () => quoteMessage(ctx, SESSION, messageId, undefined, selection)
    await expect(quote()).rejects.toThrow('Quoted text block not found')
    rows('messages')[0].status = 'processing'
    await expect(quote()).rejects.toThrow('Message is being processed')
  })

  test('successive replies quote their selected text blocks, including across segments', async () => {
    const { ctx } = database()
    const selections = [
      {
        scope: { segmentIndex: 3, groupIndex: 0 },
        partIndex: 0,
        text: 'First step',
      },
      {
        scope: { segmentIndex: 3, groupIndex: 4 },
        partIndex: 4,
        text: 'Second step',
      },
      {
        scope: { segmentIndex: 7, groupIndex: 0 },
        partIndex: 0,
        text: 'Final answer',
      },
    ]
    const quotes = []

    for (const { scope, partIndex, text: expected } of selections) {
      const target = replyTargetFor(message, record, scope)
      if (!target) throw new Error('Text block should be available for replies')
      expect(target.target.part).toEqual({
        segmentIndex: scope.segmentIndex,
        partIndex,
      })
      expect(target.text).toBe(expected)
      const quote = await quoteMessage(
        ctx,
        SESSION,
        messageId,
        target.target.part,
      )
      expect(quote.text).toBe(target.text)
      expect(quote.target?.part).toEqual(target.target.part)
      const rows = buildRows(
        [messageId],
        () => message,
        () => record,
      )
      expect(
        findPartRow(rows, message, record, quote.target!.part!),
      ).toMatchObject({
        kind: 'group',
        messageId,
        ...scope,
      })
      quotes.push(quote)
    }

    expect(quotes.map((quote) => quote.text)).toEqual(
      selections.map((item) => item.text),
    )
  })

  test('does not fall back to message text without a selected text block', () => {
    expect(replyTargetFor(message, record)).toBeUndefined()
    expect(replyTargetFor(message, record, null)).toBeUndefined()
    expect(
      replyTargetFor(message, record, { segmentIndex: 3, groupIndex: 2 }),
    ).toBeUndefined()
    expect(
      replyTargetFor(message, record, { segmentIndex: 4, groupIndex: 0 }),
    ).toBeUndefined()
  })

  test('quotes the whole attachment-only message from a preview or the sender menu', () => {
    const attachmentMessage = { ...message, parts: [file] }
    const attachmentRecord = { ...record, segments: [] }

    expect(replyTargetFor(attachmentMessage, attachmentRecord)).toMatchObject({
      target: { id: message.id },
      text: '1 attachment',
    })
    const preview = replyTargetFor(attachmentMessage, attachmentRecord, {
      segmentIndex: 0,
      groupIndex: 0,
    })
    expect(preview).toEqual(replyTargetFor(attachmentMessage, attachmentRecord))
    expect(preview?.target.part).toBeUndefined()
  })

  test('uses the whole-message count for an incomplete file block', () => {
    const partialMessage = { ...message, parts: [file] }
    const partialRecord = { ...record, segments: [], hasNewerSegments: true }

    expect(
      replyTargetFor(partialMessage, {
        ...partialRecord,
        attachmentReplyCount: 3,
      })?.text,
    ).toBe('3 attachments')
    expect(
      replyTargetFor(partialMessage, {
        ...partialRecord,
        attachmentReplyCount: 0,
      }),
    ).toBeUndefined()
  })

  test.each([
    { type: 'reasoning' as const, text: 'Thinking' },
    { type: 'file' as const, mediaType: 'image/png', url: '/image.png' },
    { ...read('call_3'), type: 'tool-other' as const },
    text('  '),
  ])('does not offer replies on a $type block beside text', (part) => {
    const mixed = { ...message, parts: [part, text('Unrelated answer')] }
    const mixedRecord = { ...record, segments: [] }
    expect(
      replyTargetFor(mixed, mixedRecord, { segmentIndex: 0, groupIndex: 0 }),
    ).toBeUndefined()
  })

  test('does not jump to another loaded segment with the same part index', () => {
    const loadedMessage = { ...message, parts: lastParts }
    const loadedRecord = { ...record, segments: record.segments.slice(1) }
    const rows = buildRows(
      [messageId],
      () => loadedMessage,
      () => loadedRecord,
    )

    expect(
      findPartRow(rows, loadedMessage, loadedRecord, {
        segmentIndex: 3,
        partIndex: 0,
      }),
    ).toBeUndefined()
  })

  test('remaps the quoted block when a copied message has different segments', async () => {
    const { ctx, rows } = database()
    const copyId = 'message_copy' as Id<'messages'>
    rows('messages').push({ _id: copyId, _creationTime: 2, selectedVersion: 1 })
    rows('messageContents').push({
      _id: 'copy',
      messageId: copyId,
      version: 1,
      segmentIndex: 0,
      parts: message.parts,
    })
    const quote = await quoteMessage(ctx, SESSION, messageId, {
      segmentIndex: 7,
      partIndex: 0,
    })

    const copy = await remapReplyQuote(
      ctx,
      quote,
      new Map([[messageId, copyId]]),
    )

    expect(copy).toMatchObject({
      text: 'Final answer',
      target: {
        id: copyId,
        creationTime: 2,
        part: { segmentIndex: 0, partIndex: firstParts.length },
      },
    })
  })

  test.each([
    { segmentIndex: 3, partIndex: 1 },
    { segmentIndex: 4, partIndex: 0 },
    { segmentIndex: 3, partIndex: 0.5 },
  ])(
    'rejects missing or non-text selections instead of quoting another block (%j)',
    async (part) => {
      const { ctx } = database()
      await expect(
        quoteMessage(ctx, SESSION, messageId, part),
      ).rejects.toThrow()
    },
  )
})

describe('quoteMessage', () => {
  const message = (overrides: Record<string, unknown>) => ({
    _id: 'message_1',
    _creationTime: 1,
    sessionId: SESSION,
    sender,
    role: 'user',
    status: 'done',
    selectedVersion: 1,
    ...overrides,
  })

  const quote = (row: ReturnType<typeof message>) => {
    const { ctx } = lifecycleDatabase({ messages: [row] })
    return quoteMessage(ctx, SESSION, row._id as Id<'messages'>)
  }

  test('rejects messages from another session', async () => {
    await expect(quote(message({ sessionId: 'session_2' }))).rejects.toThrow()
  })

  test('stores an attachment summary from the selected version across segments', async () => {
    const row = message({ selectedVersion: 2 })
    const { ctx } = lifecycleDatabase({
      messages: [row],
      messageContents: [
        {
          _id: 'old',
          messageId: row._id,
          version: 1,
          segmentIndex: 0,
          parts: [text('Old version')],
        },
        {
          _id: 'first',
          messageId: row._id,
          version: 2,
          segmentIndex: 0,
          parts: [file],
        },
        {
          _id: 'second',
          messageId: row._id,
          version: 2,
          segmentIndex: 1,
          parts: [file],
        },
      ],
    })

    const quote = await quoteMessage(ctx, SESSION, row._id as Id<'messages'>)
    expect(quote.text).toBe('2 attachments')
    expect(quote.target).toEqual({
      id: row._id as Id<'messages'>,
      creationTime: 1,
    })
  })

  test('rejects notes, notices and unsettled messages', async () => {
    const unquotable = [
      message({ type: 'presence' }),
      message({ hidden: true }),
      message({ status: 'processing' }),
    ]

    for (const row of unquotable) {
      await expect(quote(row)).rejects.toThrow()
    }
  })
})

describe('forgetQuotedMessage', () => {
  test('detaches only the replies quoting the deleted message', async () => {
    const reply = (id: string, targetId: string) => ({
      _id: id,
      replyTo: {
        target: { id: targetId, creationTime: 1 },
        sender,
        senderName: 'Quoted name',
        text: 'quoted',
      },
    })
    const { ctx, rows } = lifecycleDatabase({
      messages: [reply('reply_1', 'deleted'), reply('reply_2', 'kept')],
    })

    await forgetQuotedMessage(ctx, 'deleted' as Id<'messages'>)

    expect(rows('messages')[0].replyTo).toEqual({
      sender,
      senderName: 'Quoted name',
      text: '',
    })
    expect(rows('messages')[1].replyTo).toMatchObject({
      target: { id: 'kept' },
      text: 'quoted',
    })
  })

  test('clears only quotes from the deleted source in a multi-reference message', async () => {
    const message = { _id: 'reply', sessionId: SESSION } as Doc<'messages'>
    const removed = 'removed' as Id<'messages'>
    const kept = 'kept' as Id<'messages'>
    const quote = (id: Id<'messages'>, text: string) => ({
      target: { id, creationTime: 1 },
      sender: { type: 'user' as const, id: 'user_1' as Id<'users'> },
      senderName: 'Quoted name',
      text,
    })
    const keptQuote = quote(kept, 'Keep this')
    const { ctx, rows } = lifecycleDatabase({ messages: [message] })
    await replaceReplyQuotes(ctx, message, [
      quote(removed, 'First excerpt'),
      keptQuote,
      quote(removed, 'Second excerpt'),
    ])
    expect(rows('messageQuoteLinks')).toHaveLength(2)

    await forgetQuotedMessage(ctx, removed)

    const detached = { sender: keptQuote.sender, senderName: 'Quoted name', text: '' }
    expect(message.replyQuotes).toEqual([detached, keptQuote, detached])
    expect(rows('messageQuoteLinks').map((link) => link.sourceId)).toEqual([undefined, kept])
    await replaceReplyQuotes(ctx, message, [])
    expect(rows('messageQuoteLinks')).toHaveLength(0)
  })
})

describe('getReplyAttachment', () => {
  const messageId = 'message_1' as Id<'messages'>
  const userId = 'guest' as Id<'users'>
  const first = { ...file, filename: 'first.png', attachmentId: 'first' }
  const second = { ...file, filename: 'second.png' }

  function database(member: boolean) {
    const { ctx, rows } = lifecycleDatabase({
      sessions: [{ _id: SESSION }],
      userSessions: member
        ? [{ _id: 'member', sessionId: SESSION, userId }]
        : [{ _id: 'member', sessionId: 'other-session', userId }],
      messages: [
        {
          _id: messageId,
          sessionId: SESSION,
          selectedVersion: 2,
          status: 'done',
        },
      ],
      messageContents: [
        { _id: 'old', messageId, version: 1, segmentIndex: 0, parts: [file] },
        {
          _id: 'caption',
          messageId,
          version: 2,
          segmentIndex: 0,
          parts: [text('Caption')],
        },
        {
          _id: 'first',
          messageId,
          version: 2,
          segmentIndex: 1,
          parts: [first, second],
        },
      ],
    })
    const auth = Object.assign(ctx, { userId, role: 'user', subject: userId })
    return { rows, attachment: () => getReplyAttachment(auth, { messageId }) }
  }

  test('finds the first file in the selected version and follows attachment removal', async () => {
    const { rows, attachment } = database(true)
    expect(await attachment()).toEqual(first)

    const segment = rows('messageContents').find(({ _id }) => _id === 'first')!
    segment.parts = [second]
    expect(await attachment()).toEqual(second)

    segment.parts = []
    expect(await attachment()).toBeNull()
  })

  test('does not expose a file to a nonmember', async () => {
    const { attachment } = database(false)
    expect(await attachment()).toBeNull()
  })
})
