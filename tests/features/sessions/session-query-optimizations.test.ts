import type { Doc, Id } from '@cv/convex/_generated/dataModel'
import { getUrlMap, listBySession } from '@cv/convex/model/attachments/files'
import { getActiveStream, messagesWindow, processingMessageSegments } from '@cv/convex/model/chat/queries'
import { syncDisplayProfile } from '@cv/convex/model/displayProfiles'
import { insertMessage, sealSegment } from '@cv/convex/model/messageContents'
import { syncActivity } from '@cv/convex/model/messages'
import { NOTIFICATION_PRUNE_BATCH_SIZE, pruneOrdinaryNotifications } from '@cv/convex/model/notifications/retention'
import { getAccess, grantMembership, revokeMembership } from '@cv/convex/model/session/memberships'
import { getLogUrls, getPermissions, getStateView, list as listSessions } from '@cv/convex/model/session/sessionQueries'
import { MAX_READ_NOTIFICATIONS } from '@cv/core/limits'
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

describe('B13 sessions.list caching, cold profiles, and indexed userHidden', () => {
  test('reuses page-scoped caches and reads cold displayProfiles and sessionMembers without touching agents or settings', async () => {
    const { ctx, db, queriedTables, getCalls, resetReads } = trackedDatabase()
    const rootFolder = (await db.insert('sessionFolders', {
      ownerId: ctx.userId,
      name: 'Work',
      position: 0,
      sources: [],
    })) as Id<'sessionFolders'>
    const childFolder = (await db.insert('sessionFolders', {
      ownerId: ctx.userId,
      parentId: rootFolder,
      name: 'Backend',
      position: 0,
      sources: [],
    })) as Id<'sessionFolders'>
    const agentId = (await db.insert('agents', {
      ownerId: ctx.userId,
      name: 'Code',
    })) as Id<'agents'>
    await db.insert('settings', {
      ownerId: ctx.userId,
      displayName: 'Alex',
    })
    await syncDisplayProfile(ctx, {
      kind: 'user',
      targetId: ctx.userId,
      name: 'Alex',
    })
    await syncDisplayProfile(ctx, {
      kind: 'agent',
      targetId: agentId,
      name: 'Code',
    })

    for (let i = 0; i < 4; i++) {
      const sessionId = (await db.insert('sessions', {
        ownerId: ctx.userId,
        folderId: childFolder,
        title: `Session ${i}`,
      })) as Id<'sessions'>
      await grantMembership(ctx, {
        sessionId,
        userId: ctx.userId,
        role: 'owner',
        folderId: childFolder,
        groupKey: childFolder,
        lastMessageAt: i + 1,
        ...(i === 3 ? { userHidden: true } : {}),
      })
      await db.insert('sessionAgents', { sessionId, agentId })
    }

    resetReads()
    const result = await listSessions(ctx, {
      groupKey: childFolder,
      paginationOpts: { numItems: 20, cursor: null },
    })

    expect(result.page).toHaveLength(3)
    expect(result.page[0]!.folderPath).toBe('Work / Backend')
    expect(result.page[0]!.participants).toEqual([
      { id: ctx.userId, kind: 'user', name: 'Alex', avatarId: undefined },
      { id: agentId, kind: 'agent', name: 'Code', avatarId: undefined },
    ])

    // Cold displayProfiles avoids reading hot settings/agents rows entirely.
    expect(queriedTables).not.toContain('settings')
    expect(getCalls).not.toContain(agentId)
    // Shared user + agent profiles are each read once across all 3 sessions.
    expect(queriedTables.filter((t) => t === 'displayProfiles')).toHaveLength(2)
    // Shared folder chain (child + root) is fetched once across all 3 sessions.
    expect(getCalls.filter((id) => id === childFolder)).toHaveLength(1)
    expect(getCalls.filter((id) => id === rootFolder)).toHaveLength(1)
    // Participants read cold sessionMembers instead of re-querying userSessions per item.
    expect(queriedTables.filter((t) => t === 'userSessions')).toHaveLength(1)
    expect(queriedTables.filter((t) => t === 'sessionMembers')).toHaveLength(3)
  })
})

describe('B15 send activity folding and bounded notification retention', () => {
  test('syncActivity folds sender lastSendAt into a single userSessions patch', async () => {
    const { ctx, db } = trackedDatabase()
    const patchedIds: string[] = []
    const origPatch = db.patch.bind(db)
    const spyCtx = {
      ...ctx,
      db: {
        ...ctx.db,
        patch: async (id: string, fields: Record<string, unknown>) => {
          patchedIds.push(id)
          return origPatch(id, fields)
        },
      },
    } as unknown as typeof ctx

    const sessionId = (await db.insert('sessions', {
      ownerId: ctx.userId,
    })) as Id<'sessions'>
    const membershipId = await grantMembership(ctx, {
      sessionId,
      userId: ctx.userId,
      role: 'owner',
      groupKey: 'ungrouped',
      lastMessageAt: 1,
    })

    const now = 123_456
    const session = (await db.get(sessionId)) as Doc<'sessions'> | null
    await syncActivity(spyCtx, sessionId, [{ type: 'text', text: 'hello' }], {
      now,
      session,
      senderMembershipId: membershipId,
      lastSendAt: now,
    })

    expect(patchedIds.filter((id) => id === membershipId)).toHaveLength(1)
    expect(await db.get(membershipId)).toMatchObject({
      lastMessageAt: now,
      lastSendAt: now,
    })
  })

  test('pruneOrdinaryNotifications bounds reads per batch and schedules continuation on overflow', async () => {
    const { ctx, db, rows } = trackedDatabase()
    const scheduled: Array<Record<string, unknown>> = []
    const spyCtx = {
      ...ctx,
      scheduler: {
        runAfter: async (
          _delay: number,
          _fn: unknown,
          args: Record<string, unknown>,
        ) => {
          scheduled.push(args)
        },
      },
    } as unknown as typeof ctx

    const total = MAX_READ_NOTIFICATIONS + NOTIFICATION_PRUNE_BATCH_SIZE + 10
    for (let i = 0; i < total; i++) {
      await db.insert('notifications', {
        recipientId: ctx.userId,
        sessionId: 'session_1',
        kind: 'user_message',
        status: 'read',
        readAt: i + 1,
        sessionTitle: 'Chat',
        actorName: 'Ada',
      })
    }

    const removed = await pruneOrdinaryNotifications(spyCtx, ctx.userId, 'read')
    expect(removed).toBe(NOTIFICATION_PRUNE_BATCH_SIZE)
    expect(rows('notifications')).toHaveLength(total - NOTIFICATION_PRUNE_BATCH_SIZE)
    expect(scheduled).toEqual([
      {
        recipientId: ctx.userId,
        status: 'read',
        maxKeep: MAX_READ_NOTIFICATIONS,
      },
    ])

    const remainingRemoved = await pruneOrdinaryNotifications(
      spyCtx,
      ctx.userId,
      'read',
    )
    expect(remainingRemoved).toBe(10)
    expect(rows('notifications')).toHaveLength(MAX_READ_NOTIFICATIONS)
    expect(scheduled).toHaveLength(1)
  })
})
