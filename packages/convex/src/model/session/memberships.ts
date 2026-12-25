import type { Doc, Id } from '../../_generated/dataModel'
import type { MutationCtx, QueryCtx } from '../../_generated/server'
import { error } from '../../errors'
import { requirePage } from '../documents/access'
import { expireStream } from '../stream/expiry'
import { getSessionWithWorkspace } from './folderContext'

export type SessionAccess = Pick<Doc<'sessionMembers'>, 'sessionId' | 'userId' | 'role'>

type NewUserSession = Omit<Doc<'userSessions'>, '_id' | '_creationTime'>

/** Inserts a user's listing row alongside its cold authorization record. */
export async function grantMembership(
  ctx: MutationCtx,
  fields: NewUserSession,
  documentTargets?: Id<'documents'>[],
) {
  const id = await ctx.db.insert('userSessions', fields)
  await ctx.db.insert('sessionMembers', {
    sessionId: fields.sessionId,
    userId: fields.userId,
    role: fields.role,
    documentTargets,
  })
  return id
}

/** Deletes a user's listing row and its cold authorization record. */
export async function revokeMembership(
  ctx: MutationCtx,
  membership: Pick<Doc<'userSessions'>, '_id' | 'sessionId' | 'userId'>,
) {
  const access = await getColdAccess(ctx, membership.sessionId, membership.userId)
  await ctx.db.delete(membership._id)
  if (access) await ctx.db.delete(access._id)
}

function getColdAccess(
  ctx: QueryCtx | MutationCtx,
  sessionId: Id<'sessions'>,
  userId: Id<'users'>,
) {
  return ctx.db
    .query('sessionMembers')
    .withIndex('by_sessionId_userId',
      (q) => q.eq('sessionId', sessionId).eq('userId', userId))
    .unique()
}

export async function getMembership(
  ctx: QueryCtx | MutationCtx,
  sessionId: Id<'sessions'>,
  userId: Id<'users'>,
) {
  return ctx.db
    .query('userSessions')
    .withIndex('by_sessionId_userId',
      (q) => q.eq('sessionId', sessionId).eq('userId', userId))
    .unique()
}

async function canReadTargets(
  ctx: QueryCtx,
  userId: Id<'users'>,
  targets: Id<'documents'>[],
) {
  for (const id of targets) {
    if (!await requirePage(ctx, id, userId).catch(() => null)) return false
  }
  return true
}

/**
 * Checks session access without reading `sessions`, ancestor folders, or
 * hot `userSessions` activity fields when a cold `sessionMembers` row exists.
 */
export async function getAccess(
  ctx: QueryCtx | MutationCtx,
  sessionId: Id<'sessions'>,
  userId: Id<'users'>,
): Promise<SessionAccess | null> {
  const access = await getColdAccess(ctx, sessionId, userId)
  if (
    access?.documentTargets && !await canReadTargets(ctx, userId, access.documentTargets)
  ) return null
  if (access) return access
  return getMembership(ctx, sessionId, userId)
}

/** Requires session membership via the cold access path. */
export async function requireAccess(
  ctx: QueryCtx | MutationCtx,
  sessionId: Id<'sessions'>,
  userId: Id<'users'>,
): Promise<SessionAccess> {
  const access = await getAccess(ctx, sessionId, userId)
  if (!access) error('Not found', 404)
  return access
}

/** Requires session ownership via the cold access path. */
export async function requireOwnerAccess(
  ctx: QueryCtx | MutationCtx,
  sessionId: Id<'sessions'>,
  userId: Id<'users'>,
): Promise<SessionAccess> {
  const access = await requireAccess(ctx, sessionId, userId)
  if (access.role !== 'owner') error('Forbidden', 403)
  return access
}

/** Counts session participants, split by kind. */
export async function countParticipants(
  ctx: QueryCtx | MutationCtx,
  sessionId: Id<'sessions'>,
) {
  const [users, agents] = await Promise.all([
    ctx.db
      .query('userSessions')
      .withIndex('by_sessionId', (q) => q.eq('sessionId', sessionId))
      .collect(),
    ctx.db
      .query('sessionAgents')
      .withIndex('by_sessionId', (q) => q.eq('sessionId', sessionId))
      .collect(),
  ])
  return { userCount: users.length, agentCount: agents.length }
}

export async function getMember(
  ctx: QueryCtx | MutationCtx,
  sessionId: Id<'sessions'>,
  userId: Id<'users'>,
) {
  const [session, membership] = await Promise.all([
    getSessionWithWorkspace(ctx, sessionId),
    getMembership(ctx, sessionId, userId),
  ])
  if (!session || !membership) return null
  if (session.documentId) {
    const page = await requirePage(ctx, session.documentId, userId).catch(() => null)
    if (page?.sessionId !== sessionId) return null
  }
  if (
    session.documentTargets && !await canReadTargets(ctx, userId, session.documentTargets)
  ) return null
  return { session, membership }
}

export async function requireMember(
  ctx: QueryCtx | MutationCtx,
  sessionId: Id<'sessions'>,
  userId: Id<'users'>,
) {
  const member = await getMember(ctx, sessionId, userId)
  if (!member) error('Not found', 404)
  return member
}

export async function requireOwner(
  ctx: QueryCtx | MutationCtx,
  sessionId: Id<'sessions'>,
  userId: Id<'users'>,
) {
  const result = await requireMember(ctx, sessionId, userId)
  if (result.membership.role !== 'owner') error('Forbidden', 403)
  return result
}

export function requireEnabled(session: {
  sessionFilesPending?: boolean
  contextLock?: string
  settings?: { disabled?: boolean }
}) {
  if (session.sessionFilesPending) error('Session files are being copied', 409)
  if (session.contextLock) error('Folder sources are being updated', 409)
  if (session.settings?.disabled) error('Session is disabled', 409)
}

export async function getActiveStream(
  ctx: QueryCtx | MutationCtx,
  sessionId: Id<'sessions'>,
) {
  const stream = await ctx.db
    .query('streams')
    .withIndex('by_sessionId', (q) => q.eq('sessionId', sessionId))
    .first()

  if (!stream) return null
  if (stream.leaseExpiresAt >= Date.now()) return stream
  if (!('scheduler' in ctx)) return stream

  await expireStream(ctx, stream)
  // Finalization may reserve a replacement (for example automatic compaction).
  return ctx.db
    .query('streams')
    .withIndex('by_sessionId', (q) => q.eq('sessionId', sessionId))
    .first()
}

export async function requireNonBlockingStream(
  ctx: QueryCtx | MutationCtx,
  sessionId: Id<'sessions'>,
) {
  const stream = await getActiveStream(ctx, sessionId)
  if (stream?.command.kind === 'compact') {
    error('Session is locked by a blocking operation', 409)
  }
  return stream
}
