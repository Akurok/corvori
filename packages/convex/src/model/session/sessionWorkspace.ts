import type { Id } from '../../_generated/dataModel'
import type { MutationCtx, QueryCtx } from '../../_generated/server'
import { error } from '../../errors'
import { sharedSessionId } from '../../lib/subagent'
import { foldPaths, isPathAllowed } from '../../lib/tool/approval'
import { agentWithHome } from '../skills/homes'
import { findUserBySubject } from '../users'
import { requireEnabled, requireMember, requireOwner } from './memberships'
import { deleteStorageIfPresent } from './sessionTeardown'
import { getApprovals, getState, patchState, setApprovals } from './state'

export async function _getWorkspaceContext(
  ctx: QueryCtx,
  { sessionId, subject }: { sessionId: Id<'sessions'>; subject: string },
) {
  const user = await findUserBySubject(ctx, subject)
  if (!user) error('Profile not initialized', 409)
  const { session } = await requireOwner(ctx, sessionId, user._id)
  requireEnabled(session)
  return {
    rootId: sharedSessionId(session),
    workspace: session.workspace,
    agent: session.activeAgentId
      ? await agentWithHome(ctx, session.activeAgentId)
      : null,
  }
}

export async function _getMemberWorkspaceContext(
  ctx: QueryCtx,
  { sessionId, subject }: { sessionId: Id<'sessions'>; subject: string },
) {
  const user = await findUserBySubject(ctx, subject)
  if (!user) error('Profile not initialized', 409)
  const { session } = await requireMember(ctx, sessionId, user._id)
  requireEnabled(session)
  return { workspace: session.workspace }
}

/** Points the session at a freshly stored provider log, dropping the old one. */
export async function _patchSessionLog(
  ctx: MutationCtx,
  args: { sessionId: Id<'sessions'>; storageId: Id<'_storage'> },
) {
  const previous = (await getState(ctx, args.sessionId))?.log

  await patchState(ctx, args.sessionId, { log: args.storageId })

  if (previous !== args.storageId) {
    await deleteStorageIfPresent(ctx, previous)
  }
}

export async function allowToolPaths(
  ctx: MutationCtx,
  args: { sessionId: Id<'sessions'>; paths: string[] },
) {
  const approvals = await getApprovals(ctx, args.sessionId)
  const existing = approvals.paths ?? []
  const additions = args.paths.filter((path) => !isPathAllowed(path, existing))
  if (additions.length === 0) return args.paths

  const paths = foldPaths([...existing, ...additions])
  await setApprovals(ctx, args.sessionId, 'paths', paths)
  const saved = (await getApprovals(ctx, args.sessionId)).paths ?? []
  return args.paths.filter((path) => isPathAllowed(path, saved))
}
