/// <reference types="bun-types" />
import {
  type PartGroup,
  fromAddressForGroup,
  groupPartAddresses,
  groupParts,
  isRenderablePartGroup,
} from '@/lib/chat/parts'
import type { Doc, Id } from '@cv/convex/_generated/dataModel'
import type { Role } from '@cv/convex/lib/roles'
import {
  assertRangeDeletable,
  deleteMessage,
  deleteMessagesFrom,
} from '@cv/convex/model/chat'
import { messagePosition } from '@cv/core/message-position'
import { transcriptPartKey } from '@cv/core/transcript-parts'
import type { UIMessage } from 'ai'
import { describe, expect, test } from 'bun:test'
import { skillsDatabase } from '~/tests/helpers/skills-db'

type Message = Doc<'messages'>
type Session = Doc<'sessions'>

function message(overrides: Partial<Message>): Message {
  return {
    status: 'done',
    sender: { type: 'agent', id: 'agent-1' },
    ...overrides,
  } as Message
}

function userMessage(userId: string, overrides: Partial<Message> = {}) {
  return message({
    sender: { type: 'user', id: userId } as Message['sender'],
    ...overrides,
  })
}

function caller(userId: string, role: Role) {
  return { userId: userId as Id<'users'>, role }
}

const session = { ownerId: 'owner-1' } as Session

describe('assertRangeDeletable', () => {
  test('allows agent messages and own user messages', () => {
    const range = [message({}), userMessage('member-1'), message({})]

    expect(() =>
      assertRangeDeletable(caller('member-1', 'user'), range, session),
    ).not.toThrow()
  })

  test('rejects the whole range when it contains another user message', () => {
    const range = [
      userMessage('member-1'),
      userMessage('member-2'),
      message({}),
    ]

    expect(() =>
      assertRangeDeletable(caller('member-1', 'user'), range, session),
    ).toThrow()
  })

  test('lets the session owner delete other user messages', () => {
    const range = [userMessage('member-1'), userMessage('member-2')]

    expect(() =>
      assertRangeDeletable(caller('owner-1', 'user'), range, session),
    ).not.toThrow()
  })

  test('lets a moderator delete other user messages', () => {
    const range = [userMessage('member-1'), userMessage('member-2')]

    expect(() =>
      assertRangeDeletable(caller('member-3', 'moderator'), range, session),
    ).not.toThrow()
  })

  test('reserves join/leave notices for the owner and moderators', () => {
    const ownJoin = userMessage('member-1', { type: 'presence' })
    const agentJoin = message({ type: 'presence' })

    for (const notice of [ownJoin, agentJoin]) {
      expect(() =>
        assertRangeDeletable(caller('member-1', 'user'), [notice], session),
      ).toThrow()
      expect(() =>
        assertRangeDeletable(caller('owner-1', 'user'), [notice], session),
      ).not.toThrow()
      expect(
        () =>
        assertRangeDeletable(caller('member-3', 'moderator'), [notice], session), // prettier-ignore
      ).not.toThrow()
    }
  })

  test('rejects a range containing a processing message', () => {
    const range = [message({}), message({ status: 'processing' })]

    expect(() =>
      assertRangeDeletable(caller('owner-1', 'admin'), range, session),
    ).toThrow()
  })
})

test('deletes from the position of an anchored note in the transcript', async () => {
  const { ctx, db, rows } = skillsDatabase()
  const sessionId = await db.insert('sessions', {
    ownerId: ctx.userId,
    lastMessagePreview: 'Removed tail',
  })
  await db.insert('userSessions', {
    sessionId,
    userId: ctx.userId,
    role: 'owner',
  })
  const ids = []
  for (const time of [1, 2, 3, 4]) {
    const _id = await db.insert('messages', {
      ...message({ _creationTime: time }),
      sessionId,
      selectedVersion: 1,
    })
    ids.push(_id)
    await db.patch(_id, {
      position: messagePosition({ _id, _creationTime: time }),
    })
  }
  const [earlier, anchor, intervening, note] = ids
  const position = messagePosition(
    { _id: note, _creationTime: 4 },
    { anchor: { _id: anchor, _creationTime: 2 }, kind: 'contextNote' },
  )
  await db.patch(note, { position, type: 'workspace', hidden: true })
  await db.patch(earlier, {
    role: 'user',
    sender: { type: 'user', id: ctx.userId },
  })
  await db.insert('messageContents', {
    messageId: earlier,
    version: 1,
    segmentIndex: 0,
    parts: [
      { type: 'tool-shell', toolCallId: 'shell', input: { cmd: 'pwd' } },
    ],
  })
  await deleteMessagesFrom(ctx, { messageId: note as Id<'messages'> })
  expect(rows('messages').map((row) => row._id)).toEqual([earlier])
  expect(await db.get(intervening)).toBeNull()
  expect((await db.get(sessionId))?.lastMessagePreview).toBe('$ pwd')
})

const text = (text: string) => ({ type: 'text', text })
const tool = (type: string, id: string) => ({
  type: `tool-${type}`,
  toolCallId: id,
  state: 'output-available',
})
const step = { type: 'step-start' }

function partsOf(...parts: object[]): UIMessage['parts'] {
  return parts as UIMessage['parts']
}

function groupAt(parts: UIMessage['parts'], index: number): PartGroup {
  const group = groupParts(parts)[index]
  if (!group) throw new Error(`no group at ${index}`)
  return group
}

describe('part addresses', () => {
  test('addresses consecutive file tools individually across steps', () => {
    const parts = partsOf(
      tool('read_file', 'read1'),
      step,
      tool('read_file', 'read2'),
      tool('write_file', 'write'),
      tool('edit_file', 'edit'),
    )

    const calls = groupParts(parts).filter(isRenderablePartGroup)
    expect(calls.map((group) => groupPartAddresses(2, parts, group))).toEqual([
      [{ segmentIndex: 2, partIndex: 0 }],
      [{ segmentIndex: 2, partIndex: 2 }],
      [{ segmentIndex: 2, partIndex: 3 }],
      [{ segmentIndex: 2, partIndex: 4 }],
    ])
  })

  test('addresses a single group by its intra-segment index', () => {
    const parts = partsOf(text('a'), text('b'), text('c'))

    expect(groupPartAddresses(0, parts, groupAt(parts, 1))).toEqual([
      { segmentIndex: 0, partIndex: 1 },
    ])
  })

  test('fromAddressForGroup points at the group start', () => {
    const parts = partsOf(
      text('a'),
      tool('task', '1'),
      step,
      tool('task', '2'),
      text('b'),
    )

    expect(fromAddressForGroup(1, groupAt(parts, 1))).toEqual({
      segmentIndex: 1,
      partIndex: 1,
    })
    expect(fromAddressForGroup(0, groupAt(parts, 2))).toEqual({
      segmentIndex: 0,
      partIndex: 4,
    })
  })
})

async function multiStepRange() {
  const { ctx, db, rows } = skillsDatabase()
  ctx.role = 'user'
  const sessionId = await db.insert('sessions', { ownerId: 'other-owner' })
  await db.insert('userSessions', {
    sessionId,
    userId: ctx.userId,
    role: 'member',
  })
  const insert = (position: string) =>
    db.insert('messages', {
      ...message({}),
      sessionId,
      selectedVersion: 1,
      position,
    })
  const earlier = await insert('a')
  const anchor = (await insert('b')) as Id<'messages'>
  const later = await insert('c')
  const segments = []
  for (const [segmentIndex, parts] of [
    [0, [step, text('prefix')]],
    [3, [text('middle'), text('last')]],
  ] as const) {
    segments.push(
      await db.insert('messageContents', {
        messageId: anchor,
        version: 1,
        segmentIndex,
        parts,
      }),
    )
  }
  const start = (segmentIndex: number, partIndex: number, value: string) => ({
    messageId: anchor,
    from: {
      addresses: [{ segmentIndex, partIndex }],
      expected: {
        version: 1,
        partCount: 2,
        keys: [transcriptPartKey(text(value))],
      },
    },
  })
  return { ctx, db, rows, earlier, anchor, later, sessionId, segments, start }
}

test.each([0, 1])(
  'deletes from part %i in a later segment through the session tail',
  async (index) => {
    const f = await multiStepRange()
    await deleteMessagesFrom(
      f.ctx,
      f.start(3, index, index === 0 ? 'middle' : 'last'),
    )
    expect(f.rows('messages').map((m) => m._id)).toEqual([f.earlier, f.anchor])
    const parts = f.rows('messageContents').flatMap((s) => s.parts)
    expect(parts).toEqual([
      step,
      text('prefix'),
      ...(index ? [text('middle')] : []),
    ])
  },
)

test('removes a range anchor when only a step marker would survive', async () => {
  const f = await multiStepRange()
  await deleteMessagesFrom(f.ctx, f.start(0, 1, 'prefix'))
  expect(f.rows('messages').map((m) => m._id)).toEqual([f.earlier])
  expect(f.rows('messageContents')).toHaveLength(0)
})

test.each([
  'changed part',
  'changed version',
  'active stream',
  'protected tail',
])('rejects %s before trimming the anchor', async (condition) => {
  const f = await multiStepRange()
  if (condition === 'changed version')
    await f.db.patch(f.anchor, { selectedVersion: 2 })
  if (condition === 'active stream')
    await f.db.insert('streams', {
      sessionId: f.sessionId,
      command: { kind: 'chat' },
      leaseExpiresAt: Date.now() + 60000,
    })
  if (condition === 'protected tail')
    await f.db.patch(f.later, { sender: { type: 'user', id: 'other' } })
  const value = condition === 'changed part' ? 'replaced' : 'middle'
  await expect(
    deleteMessagesFrom(f.ctx, f.start(3, 0, value)),
  ).rejects.toThrow()
  expect(await f.db.get(f.later)).toBeTruthy()
  expect((await f.db.get(f.segments[1]))?.parts).toEqual([
    text('middle'),
    text('last'),
  ])
})

test.each(['protected', 'other session', 'missing'])(
  'group deletion rejects a %s member before removing any messages',
  async (condition) => {
    const f = await multiStepRange()
    if (condition === 'protected')
      await f.db.patch(f.later, { sender: { type: 'user', id: 'other' } })
    if (condition === 'other session')
      await f.db.patch(f.later, { sessionId: 'another-session' })
    const member = condition === 'missing' ? 'missing' : f.later
    await expect(
      deleteMessage(f.ctx, {
        messageId: f.anchor,
        groupMembers: [member as Id<'messages'>],
      }),
    ).rejects.toThrow()
    expect(await f.db.get(f.anchor)).toBeTruthy()
    expect(f.rows('messageContents')).toHaveLength(2)
  },
)
