import type { Id } from '../_generated/dataModel'
import type { MutationCtx, QueryCtx } from '../_generated/server'
import { error } from '../errors'
import type { AuthMutationCtx, AuthQueryCtx } from '../functions'
import type { PlanStatus } from '../validators/plans'
import { assertPlanContentCap } from './caps'
import { getAccess, requireAccess } from './session/memberships'

export type PlanEdit = { oldText: string; newText: string }

export type PlanLinkPart = {
  type: 'plan-link'
  snapshot: { content: string; status: PlanStatus }
}

/**
 * A snapshot of the plan, injected after certain events (compaction summary,
 * dirty-plan send) and resolved to a <plan> block at history build time.
 */
export function createPlanLinkPart(plan: {
  content: string
  status: PlanStatus
}): PlanLinkPart {
  return {
    type: 'plan-link',
    snapshot: { content: plan.content, status: plan.status },
  }
}

export async function getBySession(ctx: QueryCtx, sessionId: Id<'sessions'>) {
  return ctx.db
    .query('plans')
    .withIndex('by_sessionId', (q) => q.eq('sessionId', sessionId))
    .unique()
}

/** Creates or fully replaces the session's plan, preserving its status. */
export async function upsert(
  ctx: MutationCtx,
  sessionId: Id<'sessions'>,
  content: string,
  patch?: {
    status?: PlanStatus
    dirty?: boolean
    currentPresentationId?: Id<'planPresentations'>
  },
) {
  assertPlanContentCap(content)
  const existing = await getBySession(ctx, sessionId)
  const updatedAt = Date.now()

  if (existing) {
    await ctx.db.patch(existing._id, { content, updatedAt, ...patch })
    return existing._id
  }

  return ctx.db.insert('plans', {
    sessionId,
    content,
    status: patch?.status ?? 'draft',
    dirty: patch?.dirty,
    currentPresentationId: patch?.currentPresentationId,
    updatedAt,
  })
}

export async function dismissPlanReview(ctx: MutationCtx, sessionId: Id<'sessions'>) {
  const plan = await getBySession(ctx, sessionId)
  if (plan?.currentPresentationId) {
    await ctx.db.patch(plan._id, { currentPresentationId: undefined })
  }
}

/** Demotes the plan to a revisable draft that needs approval again. */
export async function demoteToDraft(
  ctx: MutationCtx,
  sessionId: Id<'sessions'>,
) {
  const plan = await getBySession(ctx, sessionId)
  if (plan?.status === 'approved') {
    await ctx.db.patch(plan._id, { status: 'draft' })
  }
}

export async function remove(ctx: MutationCtx, sessionId: Id<'sessions'>) {
  const existing = await getBySession(ctx, sessionId)
  if (existing) await ctx.db.delete(existing._id)
}

export async function get(
  ctx: AuthQueryCtx,
  { sessionId }: { sessionId: Id<'sessions'> },
) {
  if (!(await getAccess(ctx, sessionId, ctx.userId))) return null
  const plan = await getBySession(ctx, sessionId)
  const review = plan?.currentPresentationId
    && await ctx.db.get(plan.currentPresentationId)
  return plan && { ...plan, reviewRevision: review?.revision }
}

/** Used for user manual edits. Marks the plan as dirty for re-injection. */
export async function update(
  ctx: AuthMutationCtx,
  { sessionId, content }: { sessionId: Id<'sessions'>; content: string },
) {
  await requireAccess(ctx, sessionId, ctx.userId)
  if ((await getBySession(ctx, sessionId))?.currentPresentationId) {
    error('This plan has changed. Reopen it and try again.', 409)
  }
  await upsert(ctx, sessionId, content, { dirty: true })
}

export async function removePlan(
  ctx: AuthMutationCtx,
  { sessionId }: { sessionId: Id<'sessions'> },
) {
  await requireAccess(ctx, sessionId, ctx.userId)
  await remove(ctx, sessionId)
}
