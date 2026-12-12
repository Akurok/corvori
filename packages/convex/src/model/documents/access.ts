import type { Doc, Id } from '../../_generated/dataModel'
import type { MutationCtx, QueryCtx } from '../../_generated/server'
import { error } from '../../errors'
import type { AuthQueryCtx } from '../../functions'
import { removeForSession } from '../notifications/retention'
import { getByOwnerId } from '../settings'

export type PageId = Id<'documents'>
export type Page = Doc<'documents'>
export type UserId = Id<'users'>

export async function ancestry(ctx: QueryCtx, id: PageId) {
  const result: Page[] = []
  let current: PageId | undefined = id
  while (current) {
    const row: Page | null = await ctx.db.get(current)
    if (!row || result.some(page => page._id === current)) error('Page unavailable', 404)
    result.push(row)
    current = row.parentId
  }
  return result
}

export async function members(ctx: QueryCtx, trail: Page[]) {
  const users = new Set([trail[0].ownerId])
  for (const page of trail) {
    const grants = await ctx.db.query('documentGrants').withIndex('page',
      q => q.eq('documentId', page._id)).collect()
    for (const grant of grants) users.add(grant.userId)
  }
  return users
}

export async function sharedPage(ctx: QueryCtx, id: PageId, users: UserId[]) {
  const trail = await ancestry(ctx, id)
  if (trail.some(page => page.archived)) return
  const allowed = await members(ctx, trail)
  if (users.every(user => allowed.has(user))) return trail[0]
}

/** Recheck the binding and audience before using a document conversation. */
export async function availableConversationPage(
  ctx: QueryCtx,
  session: Doc<'sessions'>,
  users: UserId[],
) {
  if (!session.documentId || session.settings?.disabled) return
  const page = await sharedPage(ctx, session.documentId, users)
  if (page?.sessionId === session._id) return page
}

export async function requirePage(
  ctx: QueryCtx,
  id: PageId,
  user: UserId,
  allowArchive = false,
) {
  const trail = await ancestry(ctx, id)
  const page = trail[0]
  if (!allowArchive && trail.some(row => row.archived)) error('Page archived', 409)
  if (page.ownerId !== user && !(await members(ctx, trail)).has(user)) {
    error('Page unavailable', 404)
  }
  return page
}

export async function owner(ctx: AuthQueryCtx, id: PageId) {
  const page = await ctx.db.get(id)
  if (!page || page.ownerId !== ctx.userId) error('Page unavailable', 404)
  return page
}

/** An archived card can show its owner the cover, but no other media. */
export async function requireMediaAccess(
  ctx: QueryCtx,
  id: PageId,
  user: UserId,
  key?: string,
) {
  if (key) {
    const page = await ctx.db.get(id)
    if (page?.archived && page.ownerId === user && page.cover === 'asset:' + key) return
  }
  await requirePage(ctx, id, user)
}

export async function children(ctx: QueryCtx, id: PageId) {
  return ctx.db.query('documents').withIndex('children', q => q.eq('parentId', id))
    .collect()
}

export async function library(ctx: QueryCtx, user: UserId) {
  const owned = await ctx.db.query('documents').withIndex('owner',
    q => q.eq('ownerId', user)).collect()
  const grants = await ctx.db.query('documentGrants').withIndex('member',
    q => q.eq('userId', user)).collect()
  const visible = new Map(owned.map(page => [page._id, page]))
  async function visit(page: Page) {
    if (page.archived || visible.has(page._id)) return
    visible.set(page._id, page)
    for (const child of await children(ctx, page._id)) await visit(child)
  }
  for (const grant of grants) {
    const trail = await ancestry(ctx, grant.documentId)
    if (!trail.some(page => page.archived)) await visit(trail[0])
  }
  const result = []
  for (const page of visible.values()) {
    const { agentId: _agent, instructions: _instructions, ...row } = page
    let parent = row.parentId && visible.get(row.parentId)
    while (parent && !parent.archived) {
      parent = parent.parentId && visible.get(parent.parentId)
    }
    if (parent?.archived) continue
    result.push({
      ...row,
      parentId: row.parentId && visible.has(row.parentId) ? row.parentId : undefined,
      owned: row.ownerId === user,
    })
  }
  return result
}

export async function profile(ctx: QueryCtx, userId: UserId) {
  const settings = await getByOwnerId(ctx, userId)
  return { userId, name: settings?.displayName || 'Editor', avatarId: settings?.avatarId }
}

export async function context(ctx: QueryCtx, page: Page) {
  const trail = await ancestry(ctx, page._id)
  const audience = await members(ctx, trail)
  const accessible: Page[] = []
  for (const ancestor of trail) {
    const allowed = await members(ctx, await ancestry(ctx, ancestor._id))
    if (![...audience].every(id => allowed.has(id))) break
    accessible.push(ancestor)
  }
  const instructions = accessible.find(row => row.instructions)?.instructions ?? ''
  const agentId = accessible.find(row => row.agentId)?.agentId
  return { instructions, agentId, audience, root: accessible.at(-1)!._id }
}

/** Retire shared transcripts when the audience changes. Old context stays private. */
export async function retireConversations(ctx: MutationCtx, page: Page) {
  if (page.sessionId) {
    const sessionId = page.sessionId
    await removeForSession(ctx, sessionId)
    const rows = await ctx.db.query('userSessions').withIndex('by_sessionId',
      q => q.eq('sessionId', sessionId)).collect()
    for (const row of rows) await ctx.db.delete(row._id)
    await ctx.db.patch(page._id, { sessionId: undefined })
    const session = await ctx.db.get(sessionId)
    if (session) {
      await ctx.db.patch(sessionId, { settings: { ...session.settings, disabled: true } })
    }
  }
  for (const child of await children(ctx, page._id)) await retireConversations(ctx, child)
}
