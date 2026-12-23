import { browserSite } from '@cv/core/browser'
import { MAX_APPROVAL_PATHS, MAX_APPROVAL_PATTERNS } from '@cv/core/limits'
import { capApprovalPaths } from '@cv/core/workspace/path-policy'

import type { Doc, Id } from '../../_generated/dataModel'
import type { MutationCtx, QueryCtx } from '../../_generated/server'
import type { ApprovalMode, ExactShellDetails, RevokeSessionApprovalArgs } from '../../validators/approvals'
import { assertEnvironmentCap } from '../caps'
import { getSessionWithWorkspace, workspaceKey } from './folderContext'

export type SessionState = Doc<'sessionState'>

const MAX_EXACT_SHELL_DETAILS_BYTES = 128 * 1024

export type SessionStatePatch = Partial<
  Omit<SessionState, '_id' | '_creationTime' | 'sessionId' | 'updatedAt'>
>

/** A session's hot state. Absent until something writes to it. */
export async function getState(
  ctx: QueryCtx,
  sessionId: Id<'sessions'>,
): Promise<SessionState | null> {
  return ctx.db
    .query('sessionState')
    .withIndex('by_sessionId', (q) => q.eq('sessionId', sessionId))
    .unique()
}

/** Invalidates completed provider history in the same transaction as its write. */
export async function advanceCompletedHistoryRevision(
  ctx: MutationCtx,
  sessionId: Id<'sessions'>,
) {
  const state = await getState(ctx, sessionId)
  if (state) {
    await ctx.db.patch(state._id, {
      completedHistoryRevision: (state.completedHistoryRevision ?? 0) + 1,
    })
  } else {
    await ctx.db.insert('sessionState', {
      sessionId,
      stepCount: 0,
      completedHistoryRevision: 1,
      updatedAt: Date.now(),
    })
  }
}

/** Reads the successful provider-step count. */
export async function getStepCount(
  ctx: QueryCtx,
  sessionId: Id<'sessions'>,
): Promise<number> {
  return (await getState(ctx, sessionId))?.stepCount ?? 0
}

/** Advances the step reminder count after a successful invoke step. */
export async function advanceStepCount(
  ctx: MutationCtx,
  sessionId: Id<'sessions'>,
): Promise<number> {
  const next = (await getStepCount(ctx, sessionId)) + 1
  await patchState(ctx, sessionId, { stepCount: next })
  return next
}

/** Patches the state row, creating it on first write. */
export async function patchState(
  ctx: MutationCtx,
  sessionId: Id<'sessions'>,
  patch: SessionStatePatch,
): Promise<void> {
  if (patch.environment) assertEnvironmentCap(patch.environment)
  const existing = await getState(ctx, sessionId)
  const updatedAt = Date.now()

  if (existing) {
    await ctx.db.patch(existing._id, { ...patch, updatedAt })
    return
  }

  await ctx.db.insert('sessionState', {
    sessionId,
    stepCount: 0,
    ...patch,
    updatedAt,
  })
}

/** Resolves the main session that owns approvals for the whole task. */
export async function getApprovalSessionId(ctx: QueryCtx, sessionId: Id<'sessions'>) {
  let session = await ctx.db.get(sessionId)
  while (session?.parent) {
    sessionId = session.parent.sessionId
    session = await ctx.db.get(sessionId)
  }
  return sessionId
}

export async function setApprovalMode(
  ctx: MutationCtx,
  sessionId: Id<'sessions'>,
  mode: ApprovalMode,
): Promise<void> {
  sessionId = await getApprovalSessionId(ctx, sessionId)
  const approvals = await getApprovals(ctx, sessionId)
  const { mode: _current, ...remembered } = approvals

  await patchState(ctx, sessionId, {
    toolApprovals: mode === 'unrestricted' ? { ...remembered, mode } : remembered,
  })
}

/** Filters path approvals when the session workspace has changed. */
export function resolveApprovals(
  state: SessionState | null,
  workspace: Parameters<typeof workspaceKey>[0],
) {
  const approvals = state?.toolApprovals ?? {}
  return state?.pathApprovalRevision === workspaceKey(workspace)
    ? approvals
    : { ...approvals, paths: undefined }
}

export async function getApprovalState(ctx: QueryCtx, sessionId: Id<'sessions'>) {
  const ownerId = await getApprovalSessionId(ctx, sessionId)
  const state = await getState(ctx, ownerId)
  const approvals = state?.toolApprovals?.paths !== undefined
    ? resolveApprovals(
      state,
      (await getSessionWithWorkspace(ctx, ownerId))?.workspace,
    )
    : (state?.toolApprovals ?? {})
  return {
    ownerId,
    approvals: approvals.sites
      ? { ...approvals, sites: [...new Set(approvals.sites.map(browserSite))] }
      : approvals,
    exactShellDetails: state?.exactShellDetails,
  }
}

/** Reads the shared approval policy, ignoring legacy child snapshots. */
export async function getApprovals(ctx: QueryCtx, sessionId: Id<'sessions'>) {
  return (await getApprovalState(ctx, sessionId)).approvals
}

/** Removes a grant from its owning session without refreshing the workspace revision. */
export async function removeApproval(
  ctx: MutationCtx,
  { sessionId, list, value }: RevokeSessionApprovalArgs,
) {
  const state = await getState(ctx, sessionId)
  const approvals = state?.toolApprovals
  const values = approvals?.[list]
  if (!state || !values) return
  const retained = list === 'sites'
    ? values.filter(entry => browserSite(entry) !== browserSite(value))
    : values.filter(entry => entry !== value)
  if (retained.length === values.length) return

  const patch: SessionStatePatch = {
    toolApprovals: { ...approvals, [list]: retained },
  }
  if (list === 'shellExact' && state.exactShellDetails) {
    const { [value]: _removed, ...details } = state.exactShellDetails
    patch.exactShellDetails = Object.keys(details).length ? details : undefined
  }

  await ctx.db.patch(state._id, { ...patch, updatedAt: Date.now() })
}

/** Saves a verified exact grant and keeps its display details within the row budget. */
export async function rememberExactShellCommand(
  ctx: MutationCtx,
  sessionId: Id<'sessions'>,
  key: string,
  details: ExactShellDetails,
) {
  const { ownerId, approvals, exactShellDetails = {} } = await getApprovalState(
    ctx,
    sessionId,
  )
  const keys = approvals.shellExact ?? []
  const saved = keys.includes(key)
  if (saved && exactShellDetails[key]) return
  if (!saved && keys.length >= MAX_APPROVAL_PATTERNS) return

  const nextDetails = { ...exactShellDetails, [key]: details }
  const bytes = new TextEncoder().encode(JSON.stringify(nextDetails)).length
  const fits = bytes <= MAX_EXACT_SHELL_DETAILS_BYTES
  if (saved && !fits) return

  await patchState(ctx, ownerId, {
    toolApprovals: { ...approvals, shellExact: saved ? keys : [...keys, key] },
    ...(fits && { exactShellDetails: nextDetails }),
  })
}

type ApprovalList = 'sites' | 'tools' | 'shell' | 'paths'

const approvalCap = (list: ApprovalList) =>
  list === 'paths' ? MAX_APPROVAL_PATHS : MAX_APPROVAL_PATTERNS

/**
 * Appends to a remembered approval list, dropping whatever passes the cap.
 * The drop is deliberately silent since the user already approved the tool at
 * this stage.
 */
export async function appendApprovals(
  ctx: MutationCtx,
  sessionId: Id<'sessions'>,
  list: ApprovalList,
  additions: string[],
): Promise<void> {
  const existing = (await getApprovals(ctx, sessionId))[list] ?? []

  // Only cap additions
  if (existing.length >= approvalCap(list)) return

  await setApprovals(ctx, sessionId, list, [...existing, ...additions])
}

/**
 * Replaces a remembered approval list. For callers that rewrite entries rather
 * than only adding to them.
 */
export async function setApprovals(
  ctx: MutationCtx,
  sessionId: Id<'sessions'>,
  list: ApprovalList,
  values: string[],
): Promise<void> {
  sessionId = await getApprovalSessionId(ctx, sessionId)
  const approvals = await getApprovals(ctx, sessionId)

  await patchState(ctx, sessionId, {
    pathApprovalRevision: workspaceKey(
      (await getSessionWithWorkspace(ctx, sessionId))?.workspace,
    ),
    toolApprovals: {
      ...approvals,
      [list]: list === 'paths'
        ? capApprovalPaths(values)
        : values.slice(0, approvalCap(list)),
    },
  })
}
