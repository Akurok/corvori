import type { BrowserAccess } from '@cv/core/browser'
import { internal } from '../../_generated/api'
import type { Doc, Id } from '../../_generated/dataModel'
import type { QueryCtx } from '../../_generated/server'
import { error } from '../../errors'
import { type AuthMutationCtx, type AuthQueryCtx, requireRole } from '../../functions'
import type { BrowserAccessChange } from '../../validators/browser'
import { getMembership, requireOwnerAccess } from './memberships'
import { getApprovals } from './state'

export async function browserAccess(
  ctx: QueryCtx,
  sessionId: Id<'sessions'>,
  user: Pick<Doc<'users'>, '_id' | 'role'>,
): Promise<BrowserAccess> {
  const membership = await getMembership(ctx, sessionId, user._id)
  if (!membership) return 'none'
  return user.role === 'admin' ? 'control' : membership.browserAccess ?? 'none'
}

export async function current(
  ctx: AuthQueryCtx,
  { sessionId }: { sessionId: Id<'sessions'> },
) {
  const session = await ctx.db.get(sessionId)
  if (!session || session.parent || session.settings?.disabled) return null
  const userId = ctx.userId
  const access = await browserAccess(ctx, sessionId, { _id: userId, role: ctx.role })
  if (access === 'none') return null
  return {
    sessionId,
    userId,
    access,
    owner: session.ownerId === userId,
    ...(ctx.role === 'admin'
      && { sites: (await getApprovals(ctx, sessionId)).sites ?? [] }),
    admin: ctx.role === 'admin',
  }
}

export async function change(
  ctx: AuthMutationCtx,
  { sessionId, userId, access }: BrowserAccessChange,
) {
  requireRole(ctx.role, 'admin')
  await requireOwnerAccess(ctx, sessionId, ctx.userId)
  const member = await getMembership(ctx, sessionId, userId)
  if (!member) error('Session member not found', 404)
  if ((await ctx.db.get(userId))?.role === 'admin') {
    error('Admins already have control', 409)
  }
  await ctx.db.patch(member._id, {
    browserAccess: access === 'none' ? undefined : access,
  })
  await ctx.scheduler.runAfter(0, internal.actions.sessions._invalidateBrowser, {
    sessionId,
    userId,
  })
}
