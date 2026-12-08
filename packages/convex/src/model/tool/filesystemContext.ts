import type { Id } from '../../_generated/dataModel'
import type { QueryCtx } from '../../_generated/server'
import { error } from '../../errors'
import { minRole } from '../../lib/roles'
import { sharedSessionId } from '../../lib/subagent'
import type { StreamExecutionArgs } from '../../validators/streams'
import { getSessionWithWorkspace } from '../session/folderContext'
import { requireEnabled } from '../session/memberships'
import { agentWithHome } from '../skills/homes'
import { ownsExecution } from '../stream/execution'

/** Rechecks the live invoker and workspace before exposing filesystem tools. */
export async function filesystemToolContext(
  ctx: QueryCtx,
  execution: StreamExecutionArgs,
) {
  const { stream, session } = await filesystemInvocation(ctx, execution)
  return authorizedWorkspace(ctx, session, stream.agentId)
}

/** Chat members without host filesystem access can only resolve session files. */
export async function attachmentFilesystemContext(
  ctx: QueryCtx,
  execution: StreamExecutionArgs,
) {
  const { stream, session, admin } = await filesystemInvocation(ctx, execution,
    true)
  return admin
    ? authorizedWorkspace(ctx, session, stream.agentId)
    : { rootId: sharedSessionId(session) }
}

async function filesystemInvocation(
  ctx: QueryCtx,
  execution: StreamExecutionArgs,
  allowSessionOnly = false,
) {
  const stream = await ctx.db.get(execution.streamId)
  if (!ownsExecution(stream, execution)) {
    error('Filesystem invocation is no longer active', 409)
  }

  const user = await ctx.db.get(stream.invokedBy)
  if (!user) error('Forbidden', 403)
  const admin = minRole(user.role, 'admin')
  if (!admin && !allowSessionOnly) error('Forbidden', 403)

  const session = await getSessionWithWorkspace(ctx, stream.sessionId)
  if (!session) error('Not found', 404)
  requireEnabled(session)
  if (session.contextLock) {
    error('Folder sources are being updated', 409)
  }
  return { stream, session, admin }
}

async function authorizedWorkspace(
  ctx: QueryCtx,
  session: Awaited<ReturnType<typeof filesystemInvocation>>['session'],
  agentId: Id<'agents'>,
) {
  const agent = await agentWithHome(ctx, agentId)
  if (!agent) error('Not found', 404)
  if (agent.fileOperationId || agent.home?.operationId) {
    error('Personal folder is being updated', 409)
  }

  return {
    agent,
    workspace: session.workspace,
    rootId: sharedSessionId(session),
  }
}
