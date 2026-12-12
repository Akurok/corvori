import type { Id } from '@cv/convex/_generated/dataModel'
import { library, requireMediaAccess } from '@cv/convex/model/documents/access'
import { checkpoint, commit, head, readWindow, restore } from '@cv/convex/model/documents/content'
import { cleanup, deletePermanently } from '@cv/convex/model/documents/deletion'
import { conversation, create, duplicate, invite, join, update } from '@cv/convex/model/documents/pages'
import { reclaim } from '@cv/convex/model/documents/retention'
import { stage } from '@cv/convex/model/documents/staging'
import type { ReclaimArgs } from '@cv/convex/validators/documents'
import { paragraph } from '@cv/core/documents'
import { expect, test } from 'bun:test'
import { type FunctionReference, getFunctionName } from 'convex/server'
import { skillsDatabase } from '~/tests/helpers/skills-db'

function fixture() {
  const { ctx, db, rows, scheduled } = skillsDatabase()
  const removed: string[] = []
  Object.assign(ctx.db, {
    system: { get: async (_table: string, id: string) => db.get(id) },
  })
  ctx.storage = {
    delete: async (id: Id<'_storage'>) => {
      removed.push(id)
    },
  } as typeof ctx.storage
  const guest = { ...ctx, userId: 'guest' as Id<'users'> }
  async function drain() {
    while (scheduled.length) {
      const job = scheduled.shift()!
      const name = getFunctionName(job.reference as FunctionReference<'mutation'>)
      if (name === 'documents:_cleanup') {
        const { documentId } = job.args as { documentId: Id<'documents'> }
        await cleanup(ctx, documentId)
      }
      if (name === 'documents:_reclaim') await reclaim(ctx, job.args as ReclaimArgs)
    }
  }
  return { ctx, guest, db, rows, drain, removed }
}

test('only an owner may delete a still-archived branch, including nested pages and retired chats', async () => {
  const { ctx, db, rows, guest, drain } = fixture()
  rows('users').push({ _id: ctx.userId, subject: ctx.subject, role: ctx.role })
  const book = await create(ctx, 'Book')
  const chapter = await create(ctx, 'Chapter', book)
  const token = (await invite(ctx, chapter, false))!
  await join(guest, token)
  const scene = await create(guest, 'Scene', chapter)
  const sessionId = await conversation(ctx, scene)
  await stage(ctx, {
    documentId: scene,
    revision: 0,
    key: 'paste',
    sequence: 0,
    content: JSON.stringify([paragraph('pending')]),
  })
  await update(ctx, { documentId: chapter, archived: true })
  await expect(deletePermanently(guest, chapter)).rejects.toThrow()
  await update(ctx, { documentId: chapter, archived: false })
  await expect(deletePermanently(ctx, chapter)).rejects.toThrow()
  expect(await library(ctx, guest.userId)).toHaveLength(2)
  await update(ctx, { documentId: chapter, archived: true })
  expect(await deletePermanently(ctx, chapter)).toEqual([chapter, scene])
  expect(await library(ctx, ctx.userId)).toMatchObject([{ _id: book }])
  expect(await library(ctx, guest.userId)).toHaveLength(0)
  await expect(join(guest, token)).rejects.toThrow()
  await drain()
  expect(await db.get(sessionId)).toBeNull()
  expect(rows('documentHeads')).toMatchObject([{ documentId: book }])
  expect(rows('documentParts')).toHaveLength(1)
  expect(rows('documentBlockIndex')).toHaveLength(1)
  for (const table of ['documentInvites', 'documentGrants', 'documentStages']) {
    expect(rows(table)).toHaveLength(0)
  }
})

test('preserves a duplicate and its media until the last reference is deleted', async () => {
  const { ctx, guest, db, rows, drain, removed } = fixture()
  const id = await create(ctx, 'Draft')
  await join(guest, (await invite(ctx, id, false))!)
  rows('_storage').push({ _id: 'photo' })
  await update(ctx, { documentId: id, cover: 'asset:a' })
  await commit(ctx, await head(ctx, id), [paragraph('First draft')])
  const snapshot = await checkpoint(ctx, await head(ctx, id), ctx.userId, 'Version 1')
  await commit(ctx, await head(ctx, id), [paragraph('Second draft')])
  await restore(ctx, snapshot)
  await db.insert('documentAssets', {
    documentId: id,
    storageId: 'photo',
    key: 'a',
    name: 'Photo',
  })
  const copy = await duplicate(guest, id)
  await update(ctx, { documentId: id, archived: true })
  await requireMediaAccess(ctx, id, ctx.userId, 'a')
  await expect(requireMediaAccess(ctx, id, guest.userId, 'a')).rejects.toThrow()
  await expect(requireMediaAccess(ctx, id, ctx.userId, 'other')).rejects.toThrow()
  await deletePermanently(ctx, id)
  await drain()
  const window = await readWindow(guest, { documentId: copy, start: 0, end: 1 })
  expect(window.content).toContain('First draft')
  expect(removed).toEqual([])
  expect(rows('documentAssets')).toMatchObject([{ documentId: copy }])
  expect(rows('documentHistory')).toHaveLength(0)
  expect(rows('documentParts')).toHaveLength(1)
  await update(guest, { documentId: copy, archived: true })
  await deletePermanently(guest, copy)
  await drain()
  expect(removed).toEqual(['photo'])
  for (const table of [
    'documentRetentions',
    'documentParts',
    'documentBlockIndex',
    'documentAssets',
  ]) {
    expect(rows(table)).toHaveLength(0)
  }
})

test('checks older uncounted retention markers against surviving snapshots', async () => {
  const { ctx, rows, drain } = fixture()
  const id = await create(ctx, 'Original')
  const copy = await duplicate(ctx, id)
  delete rows('documentRetentions')[0].extra
  const snapshot = await checkpoint(ctx, await head(ctx, copy), ctx.userId, 'Original')
  await commit(ctx, await head(ctx, copy), [paragraph('New edition')])
  await update(ctx, { documentId: id, archived: true })
  await deletePermanently(ctx, id)
  await drain()
  await restore(ctx, snapshot)
  expect(rows('documentParts')).toHaveLength(2)
  await update(ctx, { documentId: copy, archived: true })
  await deletePermanently(ctx, copy)
  await drain()
  expect(rows('documentParts')).toHaveLength(0)
  expect(rows('documentRetentions')).toHaveLength(0)
})
