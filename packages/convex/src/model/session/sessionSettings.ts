import { internal } from '../../_generated/api'
import type { Id } from '../../_generated/dataModel'
import type { MutationCtx } from '../../_generated/server'
import { error } from '../../errors'
import { type AuthMutationCtx, requireRole } from '../../functions'
import type { ApprovalMode, RevokeSessionApprovalArgs } from '../../validators/approvals'
import type { SessionMode } from '../../validators/sessionModes'
import type { UpdateSessionArgs } from '../../validators/sessions'
import { demoteToDraft, dismissPlanReview } from '../plans'
import { ensureForUser as ensureSettingsForUser } from '../settings'
import { stopForSession } from '../stream/lifecycle'
import { syncTitle } from '../userSessions'
import { requireAccess, requireMember, requireNonBlockingStream, requireOwnerAccess } from './memberships'
import { resolveSessionModel } from './models'
import { requireActiveAgentOwner } from './sessionAccess'
import { requireLinkedAgent } from './sessionAccess'
import { getApprovalSessionId, patchState, removeApproval, setApprovalMode as setStateApprovalMode } from './state'

export async function update(
  ctx: AuthMutationCtx,
  { sessionId, ...patch }: UpdateSessionArgs,
) {
  await requireOwnerAccess(ctx, sessionId, ctx.userId)

  if ('activeAgentId' in patch) {
    await requireNonBlockingStream(ctx, sessionId)
    if (patch.activeAgentId) {
      await requireLinkedAgent(ctx, sessionId, patch.activeAgentId)
    }
  }

  const session = await ctx.db.get(sessionId)
  if (session?.parent && patch.title !== undefined && patch.title !== session.title) {
    error('Sub-agent task names cannot be changed', 409)
  }

  await ctx.db.patch(sessionId, {
    ...(typeof patch.title === 'string' ? { title: patch.title } : {}),
    ...('activeAgentId' in patch
      ? { activeAgentId: patch.activeAgentId ?? undefined }
      : {}),
    ...(patch.settings
      ? { settings: { ...session?.settings, ...patch.settings } }
      : {}),
  })

  if (typeof patch.title === 'string') {
    await syncTitle(ctx, sessionId, patch.title)
  }

  if (patch.settings?.disabled) await stopForSession(ctx, sessionId)
}

/** Selects the model for one session and remembers it for future sessions. */
export async function setModel(
  ctx: AuthMutationCtx,
  {
    sessionId,
    modelId,
    reasoningEffort,
  }: {
    sessionId: Id<'sessions'>
    modelId: string
    reasoningEffort: string
  },
) {
  const agent = await requireActiveAgentOwner(ctx, sessionId)
  if (agent.modelOverride) error('Model is overridden by this agent', 409)
  const model = await resolveSessionModel(ctx, agent.ownerId, modelId)

  await ctx.db.patch(sessionId, { model, reasoningEffort })
  await ensureSettingsForUser(ctx, ctx.userId, {
    recentModel: modelId,
    recentReasoning: reasoningEffort,
  })
}

/** Selects reasoning effort for one session and its future session default. */
export async function setReasoningEffort(
  ctx: AuthMutationCtx,
  {
    sessionId,
    reasoningEffort,
  }: { sessionId: Id<'sessions'>; reasoningEffort: string },
) {
  const agent = await requireActiveAgentOwner(ctx, sessionId)
  if (agent.modelOverride?.reasoningEffort !== undefined) {
    error('Reasoning is overridden by this agent', 409)
  }
  await ctx.db.patch(sessionId, { reasoningEffort })
  await ensureSettingsForUser(ctx, ctx.userId, {
    recentReasoning: reasoningEffort,
  })
}

export async function setMode(
  ctx: AuthMutationCtx,
  { sessionId, mode }: { sessionId: Id<'sessions'>; mode: SessionMode },
) {
  const { session } = await requireMember(ctx, sessionId, ctx.userId)
  const next = mode === 'plan' ? mode : undefined
  if (session.mode === next) return
  await ctx.db.patch(sessionId, { mode: next })

  // Re-entering plan mode reopens an approved plan for revision
  if (mode === 'plan') await demoteToDraft(ctx, sessionId)
  else await dismissPlanReview(ctx, sessionId)
}

export async function setApprovalMode(
  ctx: AuthMutationCtx,
  { sessionId, mode }: { sessionId: Id<'sessions'>; mode: ApprovalMode },
) {
  requireRole(ctx.role, 'admin')
  await requireAccess(ctx, sessionId, ctx.userId)
  await setStateApprovalMode(ctx, sessionId, mode)
}

export async function revokeApproval(
  ctx: AuthMutationCtx,
  args: RevokeSessionApprovalArgs,
) {
  requireRole(ctx.role, 'admin')
  await requireAccess(ctx, args.sessionId, ctx.userId)
  const ownerId = await getApprovalSessionId(ctx, args.sessionId)
  if (ownerId !== args.sessionId) await requireAccess(ctx, ownerId, ctx.userId)
  await removeApproval(ctx, { ...args, sessionId: ownerId })
  if (args.list === 'sites') {
    await ctx.scheduler.runAfter(0, internal.actions.sessions._revokeBrowserSite, {
      sessionId: ownerId,
      site: args.value,
    })
  }
}

export async function setDisabled(
  ctx: AuthMutationCtx,
  { sessionId, disabled }: { sessionId: Id<'sessions'>; disabled: boolean },
) {
  await requireOwnerAccess(ctx, sessionId, ctx.userId)
  const session = await ctx.db.get(sessionId)
  await ctx.db.patch(sessionId, {
    settings: { ...session?.settings, disabled },
  })
  if (disabled) {
    await stopForSession(ctx, sessionId)
    await ctx.scheduler.runAfter(0, internal.actions.sessions._invalidateBrowser, {
      sessionId,
    })
  }
}

export async function setHidden(
  ctx: AuthMutationCtx,
  { sessionId, hidden }: { sessionId: Id<'sessions'>; hidden: boolean },
) {
  // Hiding a shared session only affects this member's sidebar
  const { membership } = await requireMember(ctx, sessionId, ctx.userId)
  await ctx.db.patch(membership._id, { userHidden: hidden || undefined })
}

export async function _patchEnvironment(
  ctx: MutationCtx,
  args: { sessionId: Id<'sessions'>; environment: Record<string, unknown> },
) {
  await patchState(ctx, args.sessionId, { environment: args.environment })
}
