import type { Id } from '@cv/convex/_generated/dataModel'
import { library } from '@cv/convex/model/documents/access'
import { checkpoint, head, readWindow, restore, save } from '@cv/convex/model/documents/content'
import { movePage } from '@cv/convex/model/documents/ordering'
import { conversation, create, invite, join, removeMember, update } from '@cv/convex/model/documents/pages'
import { discard, stage } from '@cv/convex/model/documents/staging'
import { notifyAgentEvent } from '@cv/convex/model/notifications/records'
import { getAccess, getMember } from '@cv/convex/model/session/memberships'
import { CHUNK_BYTES, encoder, paragraph } from '@cv/core/documents'
import { comparePosition } from '@cv/core/utils/folder-tree'
import { expect, test } from 'bun:test'
import { skillsDatabase } from '~/tests/helpers/skills-db'

test('orders siblings with tied positions, rejects stale moves and protects shared branches', async () => {
  const { ctx, db } = skillsDatabase()
  const guest = { ...ctx, userId: 'guest' as Id<'users'> }
  const book = await create(ctx, 'Book')
  const first = await create(ctx, 'First', book)
  const second = await create(ctx, 'Second', book)
  const last = await create(ctx, 'Last', book)
  const scene = await create(ctx, 'Scene', last)
  const other = await create(guest, 'Other')
  await join(guest, (await invite(ctx, book, false))!)
  const move = { documentId: last, parentId: book, beforeId: first }
  await expect(movePage(guest, move)).rejects.toThrow()
  await expect(movePage(ctx, { documentId: first, parentId: other })).rejects.toThrow()
  await expect(movePage(ctx, { documentId: book, parentId: scene })).rejects.toThrow()
  await db.patch(first, { position: 1 })
  await db.patch(second, { position: 1 })
  await movePage(ctx, move)
  const children = await ctx.db.query('documents').withIndex('children',
    q => q.eq('parentId', book)).collect()
  expect(children.sort(comparePosition).map(row => row._id)).toEqual([
    last,
    first,
    second,
  ])
  expect((await db.get(scene))?.parentId).toBe(last)
  await movePage(ctx, { documentId: first, parentId: null })
  await expect(movePage(ctx, move)).rejects.toThrow()
  await update(ctx, { documentId: book, archived: true })
  await expect(movePage(ctx, { documentId: first, parentId: second })).rejects.toThrow()
  await expect(movePage(ctx, { documentId: last, parentId: null })).rejects.toThrow()
})

test('reparenting keeps a private chat until the move changes inherited access', async () => {
  const { ctx, rows, db } = skillsDatabase()
  rows('users').push({ _id: ctx.userId, subject: ctx.subject, role: ctx.role })
  const guest = { ...ctx, userId: 'guest' as Id<'users'> }
  const book = await create(ctx, 'Book')
  const documentId = await create(ctx, 'Scene')
  const privateChat = await conversation(ctx, documentId)
  await movePage(ctx, { documentId, parentId: book })
  await update(ctx, { documentId, title: 'The crossing' })
  const pages = await library(ctx, ctx.userId)
  expect(pages.find(page => page._id === documentId)?.sessionId).toBe(privateChat)
  expect(await library(ctx, guest.userId)).toHaveLength(0)

  const agentId = 'writer' as Id<'agents'>
  rows('agents').push({ _id: agentId, name: 'Editor' })
  const event = { sessionId: privateChat, agentId, kind: 'turn_completed' as const }
  await notifyAgentEvent(ctx, event)
  expect(rows('notifications')).toHaveLength(1)
  expect(rows('notifications')[0]).toMatchObject({
    recipientId: ctx.userId,
    documentId,
    sessionTitle: 'The crossing',
  })

  const shared = await create(ctx, 'Shared')
  await join(guest, (await invite(ctx, shared, false))!)
  await movePage(ctx, { documentId, parentId: shared })
  expect((await db.get(documentId))?.sessionId).toBeUndefined()
  expect(rows('userSessions').some(row => row.sessionId === privateChat)).toBe(false)
  await notifyAgentEvent(ctx, event)
  expect(rows('notifications')).toHaveLength(0)
  expect(await getAccess(ctx, privateChat, ctx.userId)).toBeNull()
  const chat = await conversation(ctx, documentId)
  expect(await getAccess(ctx, chat, guest.userId)).toMatchObject({ role: 'member' })
  await removeMember(ctx, shared, guest.userId)
  expect(await getAccess(ctx, chat, guest.userId)).toBeNull()
  expect(await getMember(ctx, chat, guest.userId)).toBeNull()
})

test('branch sharing, concurrent saves, large block fragments, recovery and revocation', async () => {
  const { ctx, rows } = skillsDatabase()
  const guest = { ...ctx, userId: 'guest' as Id<'users'> }
  const book = await create(ctx, 'Book')
  const branch = await create(ctx, 'Chapter', book)
  const documentId = await create(ctx, 'Scene', branch)
  const window = { documentId, start: 0, end: 1 }
  await expect(readWindow(guest, window)).rejects.toThrow()
  const token = await invite(ctx, branch, false)
  await join(guest, token!)
  await expect(readWindow(guest, { ...window, documentId: book })).rejects.toThrow()
  const content = JSON.stringify([paragraph('📖'.repeat(85000))])
  const edit = { ...window, revision: 0, key: 'a', content }
  expect((await save(guest, edit))?.revision).toBe(1)
  expect(await save(ctx, { ...edit, key: 'b' })).toBeNull()
  expect((await readWindow(ctx, window)).content).toBe(content)
  for (const part of rows('documentParts')) {
    expect(encoder.encode(String(part.body)).length).toBeLessThanOrEqual(CHUNK_BYTES)
  }
  const revision = await checkpoint(ctx, await head(ctx, documentId), ctx.userId,
    'Manuscript')
  await save(ctx, {
    ...edit,
    revision: 1,
    content: JSON.stringify([paragraph('edited')]),
  })
  await restore(guest, revision)
  expect((await readWindow(ctx, window)).content).toBe(content)
  await expect(update(ctx, { documentId: book, parentId: branch })).rejects.toThrow()
  await expect(update(guest, { documentId, archived: true })).rejects.toThrow()
  await invite(ctx, branch, true)
  await removeMember(ctx, branch, guest.userId)
  await expect(join(guest, token!)).rejects.toThrow()
  await expect(readWindow(guest, window)).rejects.toThrow()
})

test('stages two chunks, publishes them together and retires abandoned payloads', async () => {
  const { ctx, rows } = skillsDatabase()
  const documentId = await create(ctx, 'Draft')
  const input = { documentId, revision: 0, key: 'paste' }
  const batches = await Promise.all(
    ['one', 'two', 'aborted'].map((text, sequence) =>
      stage(ctx, { ...input, sequence, content: JSON.stringify([paragraph(text)]) })
    ),
  )
  const window = { documentId, start: 0, end: 1 }
  expect((await readWindow(ctx, window)).content).not.toContain('one')
  await discard(ctx, batches[2]!)
  expect(rows('documentParts')).toHaveLength(3)
  const result = await save(ctx, {
    ...input,
    ...window,
    content: '',
    stages: [batches[0]!, batches[1]!],
  })
  expect(result?.revision).toBe(1)
  await discard(ctx, batches[0]!)
  expect(rows('documentParts')).toHaveLength(2)
  expect(rows('documentStages')).toHaveLength(0)
  const snapshot = await readWindow(ctx, { ...window, end: 2 })
  expect(snapshot.content).toContain('one')
  expect(snapshot.content).toContain('two')
})

test('a document picker can only start a conversation with an authorized agent', async () => {
  const { ctx, rows, db } = skillsDatabase()
  rows('users').push({ _id: ctx.userId, subject: ctx.subject, role: ctx.role })
  const guest = { ...ctx, userId: 'guest' as Id<'users'> }
  const documentId = await create(ctx, 'Draft')
  const privateAgent = await db.insert('agents', { ownerId: ctx.userId }) as Id<'agents'>
  await join(guest, (await invite(ctx, documentId, false))!)
  await expect(conversation(guest, documentId, privateAgent)).rejects.toThrow()
  expect(rows('sessions')).toHaveLength(0)
  const sessionId = await conversation(ctx, documentId, privateAgent)
  expect(await conversation(guest, documentId)).toBe(sessionId)
  expect(rows('sessions')[0].activeAgentId).toBe(privateAgent)

  const child = await create(guest, 'Chapter', documentId)
  const guestAgent = await db.insert('agents', { ownerId: guest.userId }) as Id<'agents'>
  const guestSession = await conversation(guest, child, guestAgent)
  expect((await db.get(guestSession))?.activeAgentId).toBe(guestAgent)
  expect(rows('userSessions').every(row => row.hidden)).toBe(true)
})
