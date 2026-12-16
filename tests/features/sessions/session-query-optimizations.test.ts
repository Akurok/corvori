import type { Doc, Id } from '@cv/convex/_generated/dataModel'
import { getUrlMap, listBySession } from '@cv/convex/model/attachments/files'
import { getActiveStream, messagesWindow, processingMessageSegments } from '@cv/convex/model/chat/queries'
import { insertMessage, sealSegment } from '@cv/convex/model/messageContents'
import { getAccess, grantMembership, revokeMembership } from '@cv/convex/model/session/memberships'
import { getLogUrls, getPermissions, getStateView } from '@cv/convex/model/session/sessionQueries'
import { serializedSize } from '@cv/core/utils/size'
import { describe, expect, test } from 'bun:test'
import { skillsDatabase } from '~/tests/helpers/skills-db'

function trackedDatabase() {
  const { ctx, db, rows } = skillsDatabase()
  const queriedTables: string[] = []
  const getCalls: string[] = []
  const storageUrlCalls: string[] = []

  const trackedDb = {
    ...db,
    get: async (id: string) => {
      getCalls.push(id)
      return db.get(id)
    },
    query: (table: string) => {
      queriedTables.push(table)
      return db.query(table)
    },
  }
  const trackedCtx = {
    ...ctx,
    role: 'admin' as const,
    db: trackedDb,
    storage: {
      getUrl: async (id: string) => {
        storageUrlCalls.push(id)
        return `https://files.test/${id}`
      },
    },
  } as unknown as typeof ctx & { role: 'admin' }

  const resetReads = () => {
    queriedTables.length = 0
    getCalls.length = 0
    storageUrlCalls.length = 0
  }

  return {
    ctx: trackedCtx,
    db: trackedDb,
    rows,
    queriedTables,
    getCalls,
    storageUrlCalls,
    resetReads,
  }
}

describe('B6 cold sessionMembers access isolation', () => {
  test('auth-only queries read sessionMembers without touching sessions, folders, or userSessions', async () => {
    const { ctx, db, queriedTables, getCalls, resetReads } = trackedDatabase()
    const folderId = (await db.insert('sessionFolders', {
      ownerId: ctx.userId,
      name: 'Work',
      position: 0,
      sources: [],
    })) as Id<'sessionFolders'>
    const sessionId = (await db.insert('sessions', {
      ownerId: ctx.userId,
      folderId,
    })) as Id<'sessions'>
    const membershipId = await grantMembership(ctx, {
      sessionId,
      userId: ctx.userId,
      role: 'owner',
      groupKey: folderId,
      lastMessageAt: 1,
    })

    resetReads()
    await messagesWindow(ctx, {
      sessionId,
      anchor: null,
      direction: 'older',
      limit: 10,
    })
    await processingMessageSegments(ctx, { sessionId })
    await getActiveStream(ctx, { sessionId })
    await getLogUrls(ctx, { sessionId })
    await listBySession(ctx, { sessionId })

    expect(queriedTables).toContain('sessionMembers')
    expect(queriedTables).not.toContain('userSessions')
    expect(queriedTables).not.toContain('sessionFolders')
    expect(getCalls).not.toContain(sessionId)
    expect(getCalls).not.toContain(folderId)

    // State/permissions queries skip userSessions and ancestor folders when no path approvals exist.
    resetReads()
    await getStateView(ctx, { sessionId })
    await getPermissions(ctx, { sessionId })
    expect(queriedTables).toContain('sessionMembers')
    expect(queriedTables).not.toContain('userSessions')
    expect(queriedTables).not.toContain('sessionFolders')
    expect(getCalls).not.toContain(folderId)

    // Revoking deletes both userSessions and sessionMembers immediately.
    await revokeMembership(ctx, {
      _id: membershipId,
      sessionId,
      userId: ctx.userId,
    })
    expect(await getAccess(ctx, sessionId, ctx.userId)).toBeNull()
  })

  test('falls back to userSessions when a legacy row has no sessionMembers record', async () => {
    const { ctx, db } = trackedDatabase()
    const sessionId = (await db.insert('sessions', {
      ownerId: ctx.userId,
    })) as Id<'sessions'>
    await db.insert('userSessions', {
      sessionId,
      userId: ctx.userId,
      role: 'member',
    })

    const access = await getAccess(ctx, sessionId, ctx.userId)
    expect(access).toMatchObject({
      sessionId,
      userId: ctx.userId,
      role: 'member',
    })
  })
})

describe('B12 messagesWindow persisted sizes and chunked batching', () => {
  test('persists exact transcriptSizeBytes on insert and seal, and stops before unread batches', async () => {
    const { ctx, db, rows, queriedTables, resetReads } = trackedDatabase()
    const sessionId = (await db.insert('sessions', {
      ownerId: ctx.userId,
    })) as Id<'sessions'>
    await grantMembership(ctx, {
      sessionId,
      userId: ctx.userId,
      role: 'owner',
      groupKey: 'ungrouped',
      lastMessageAt: 1,
    })

    // Seed 24 messages (>16 batch size) so batch 2 is skipped when budget runs out in batch 1.
    const payload = 'x'.repeat(500)
    for (let i = 0; i < 24; i++) {
      await insertMessage(
        ctx,
        {
          sessionId,
          role: 'assistant',
          sender: { type: 'user', id: ctx.userId },
          status: 'done',
          skipLinkPreviews: true,
        },
        [
          { type: 'text', text: `msg-${i}-${payload}` },
          {
            type: 'file-link',
            path: '/a.ts',
            snapshot: {
              kind: 'text',
              path: '/a.ts',
              content: 'dropped-in-transcript',
              truncated: false,
            },
          },
        ],
      )
    }

    const firstRow = rows('messageContents')[0] as Doc<'messageContents'>
    const expectedParts = [
      { type: 'text', text: `msg-0-${payload}` },
      { type: 'file-link', path: '/a.ts' },
    ]
    expect(firstRow.transcriptSizeBytes).toBe(serializedSize(expectedParts))

    // Sealing updates transcriptSizeBytes with memorySnapshots applied.
    const sealedParts = [
      {
        type: 'tool-update_memory',
        toolCallId: 'call_1',
        state: 'output-available',
        output: { ok: true },
      },
    ]
    const rowWithSnapshot = {
      ...firstRow,
      memorySnapshots: [{ callId: 'call_1', text: 'before' }],
    }
    await sealSegment(ctx, rowWithSnapshot, sealedParts)
    const updated = (await db.get(firstRow._id)) as Doc<'messageContents'>
    expect(updated.transcriptSizeBytes).toBe(
      serializedSize([{ ...sealedParts[0], previousMemoryText: 'before' }]),
    )

    // Budget fits only ~3 messages, so only the first batch of 16 rows should be queried.
    resetReads()
    const result = await messagesWindow(ctx, {
      sessionId,
      anchor: null,
      direction: 'older',
      limit: 50,
      budgetBytes: 2_000,
    })

    expect(result.page.length).toBeGreaterThan(0)
    expect(result.page.length).toBeLessThan(16)
    expect(result.hasOlder).toBe(true)
    const contentQueries = queriedTables.filter((t) => t === 'messageContents')
    expect(contentQueries.length).toBe(16)
  })
})

describe('B14 attachments.getUrlMap deduplication and parallel resolution', () => {
  test('deduplicates ids, session checks, files, and storage urls while blocking unauthorized rows', async () => {
    const { ctx, db, queriedTables, storageUrlCalls, resetReads } = trackedDatabase()
    const allowedSession = (await db.insert('sessions', {
      ownerId: ctx.userId,
    })) as Id<'sessions'>
    const foreignSession = (await db.insert('sessions', {
      ownerId: 'other_user',
    })) as Id<'sessions'>
    await grantMembership(ctx, {
      sessionId: allowedSession,
      userId: ctx.userId,
      role: 'owner',
      groupKey: 'ungrouped',
      lastMessageAt: 1,
    })

    const sharedFile = (await db.insert('attachmentFiles', {
      storageId: 'storage_main',
      previewStorageId: 'storage_preview',
      filename: 'diagram.png',
      mediaType: 'image/png',
      byteLength: 1024,
    })) as Id<'attachmentFiles'>
    const foreignFile = (await db.insert('attachmentFiles', {
      storageId: 'storage_secret',
      filename: 'secret.png',
      mediaType: 'image/png',
      byteLength: 2048,
    })) as Id<'attachmentFiles'>

    const att1 = (await db.insert('attachments', {
      sessionId: allowedSession,
      fileId: sharedFile,
      storageId: 'storage_main',
      previewStorageId: 'storage_preview',
      uploaderId: ctx.userId,
      filename: 'diagram.png',
      mediaType: 'image/png',
    })) as Id<'attachments'>
    const att2 = (await db.insert('attachments', {
      sessionId: allowedSession,
      fileId: sharedFile,
      storageId: 'storage_main',
      previewStorageId: 'storage_preview',
      uploaderId: ctx.userId,
      filename: 'diagram-copy.png',
      mediaType: 'image/png',
    })) as Id<'attachments'>
    const pending = (await db.insert('attachments', {
      sessionId: allowedSession,
      fileId: sharedFile,
      storageId: 'storage_main',
      uploaderId: ctx.userId,
      pendingSendId: 'send_1',
      filename: 'pending.png',
      mediaType: 'image/png',
    })) as Id<'attachments'>
    const foreign = (await db.insert('attachments', {
      sessionId: foreignSession,
      fileId: foreignFile,
      storageId: 'storage_secret',
      uploaderId: 'other_user',
      filename: 'secret.png',
      mediaType: 'image/png',
    })) as Id<'attachments'>

    resetReads()
    const urls = await getUrlMap(ctx, {
      ids: [att1, att1, att2, pending, foreign],
    })

    expect(Object.keys(urls).sort()).toEqual([att1, att2].sort())
    expect(urls[att1]).toMatchObject({
      url: 'https://files.test/storage_main',
      previewUrl: 'https://files.test/storage_preview',
      filename: 'diagram.png',
      byteLength: 1024,
    })
    expect(urls[att2].url).toBe('https://files.test/storage_main')

    // Access checked once per unique session (allowedSession + foreignSession), never touching sessions/folders.
    expect(queriedTables.filter((t) => t === 'sessionMembers')).toHaveLength(2)
    expect(queriedTables).not.toContain('sessionFolders')
    // Storage URL resolved once per unique storageId (shared across att1 & att2; foreignFile never fetched).
    expect(storageUrlCalls.sort()).toEqual(['storage_main', 'storage_preview'])
  })
})
