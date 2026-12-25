import { internal } from '../../_generated/api'
import type { Doc, Id } from '../../_generated/dataModel'
import type { MutationCtx } from '../../_generated/server'
import { error } from '../../errors'
import type { AuthMutationCtx } from '../../functions'
import * as Attachments from '../attachments/files'
import { removeChanges } from '../changes/sets'
import { removeQuoteLinks } from '../chat/quoteLinks'
import { revoke as revokeMcp } from '../mcp/runtime'
import { deleteVersions } from '../messageContents'
import { removeForSession as removeNotifications } from '../notifications/records'
import { cancelForSession as cancelScheduledEvents } from '../scheduledEvents'
import { remove as removeStream, stopForSession } from '../stream/lifecycle'
import { settleRun } from '../tasks/outcomes'
import { removeAuthorProfiles } from './authorProfileLifecycle'
import { removeForSession as removeSessionCache } from './cache'
import { requireOwner } from './memberships'
import { getState } from './state'

// Left intentionally unwired for now
export async function removeAll(ctx: AuthMutationCtx) {
  const owned = await ctx.db
    .query('sessions')
    .withIndex('by_ownerId', (q) => q.eq('ownerId', ctx.userId))
    .collect()

  for (const session of owned) {
    // Children are cascade-deleted with their parent
    if (!session.parent) await remove(ctx, { sessionId: session._id })
  }
}

export async function remove(
  ctx: AuthMutationCtx,
  { sessionId }: { sessionId: Id<'sessions'> },
) {
  const { session } = await requireOwner(ctx, sessionId, ctx.userId)
  await teardown(ctx, session)
}

/** Archived pages have already revoked membership in their private sessions. */
export async function removeDocumentSession(
  ctx: MutationCtx,
  documentId: Id<'documents'>,
) {
  const session = await ctx.db.query('sessions')
    .withIndex('by_documentId', q => q.eq('documentId', documentId)).first()
  if (!session) return false
  await teardown(ctx, session)
  return true
}

async function teardown(ctx: MutationCtx, session: Doc<'sessions'>) {
  const sessionId = session._id

  if (!session.parent) {
    const operationId = await ctx.db.insert('sessionFileOperations', {
      kind: 'delete',
      sessionId,
      nextAttemptAt: Date.now(),
    })
    await ctx.scheduler.runAfter(
      0,
      internal.actions.sessions._runSessionFileOperation,
      { operationId },
    )
  }
  if (session.taskRunId) {
    await settleRun(ctx, session.taskRunId, 'failed', 'Session deleted.')
    await ctx.db.patch(session.taskRunId, { sessionId: undefined })
  }
  await revokeMcp(ctx, { sessionId }, 'Session deleted')
  await stopForSession(ctx, sessionId)
  await cancelScheduledEvents(ctx, sessionId)

  // Read before the state row is deleted below
  const log = (await getState(ctx, sessionId))?.log

  const children = await ctx.db
    .query('sessions')
    .withIndex('by_parentSessionId', (q) => q.eq('parent.sessionId', sessionId))
    .collect()

  for (const child of children) {
    // A child belongs to its parent even after its document access expires.
    if (child.ownerId !== session.ownerId) error('Forbidden', 403)
    await teardown(ctx, child)
  }

  await removeSessionCache(ctx, sessionId)

  const sessionTables = [
    'attachmentSends',
    'sessionMembers',
    'userSessions',
    'sessionShares',
    'sessionAgents',
    'plans',
    'planPresentations',
    'todos',
    'mcpBrokerNames',
    'sessionState',
    'typing',
    'shellJobs',
    'shellOutputDeliveries',
    'attachmentCursors',
    'attachmentCursorReceipts',
  ] as const

  for (const table of sessionTables) {
    const rows = await ctx.db
      .query(table)
      .withIndex('by_sessionId', (q) => q.eq('sessionId', sessionId))
      .collect()

    for (const row of rows) {
      await ctx.db.delete(row._id)
    }
  }

  await removeNotifications(ctx, sessionId)

  const streams = await ctx.db
    .query('streams')
    .withIndex('by_sessionId', (q) => q.eq('sessionId', sessionId))
    .collect()

  for (const stream of streams) {
    await removeStream(ctx, stream._id)
  }

  const attachments = await ctx.db
    .query('attachments')
    .withIndex('by_sessionId', (q) => q.eq('sessionId', sessionId))
    .collect()

  for (const attachment of attachments) {
    await Attachments.removeAttachment(ctx, attachment)
  }

  await removeChanges(ctx, sessionId)
  await deleteStorageIfPresent(ctx, log)

  const messages = await ctx.db
    .query('messages')
    .withIndex('by_sessionId', (q) => q.eq('sessionId', sessionId))
    .collect()

  for (const message of messages) {
    await deleteVersions(ctx, message._id)
    if (message.replyQuotes) await removeQuoteLinks(ctx, message._id)
    await ctx.db.delete(message._id)
  }

  if (!session.parent) {
    const reservations = await ctx.db
      .query('sessionTaskDirectories')
      .withIndex('by_rootId_name', (q) => q.eq('rootId', sessionId))
      .collect()
    for (const reservation of reservations) await ctx.db.delete(reservation._id)
  }
  await ctx.db.delete(sessionId)

  await removeAuthorProfiles(ctx, sessionId)
}

export async function deleteStorageIfPresent(
  ctx: MutationCtx,
  storageId: Id<'_storage'> | undefined,
) {
  if (storageId) await ctx.storage.delete(storageId).catch(() => {})
}
