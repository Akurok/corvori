import type { Id } from '../../_generated/dataModel'
import { type AuthMutationCtx, requireRole } from '../../functions'
import type { ApprovalMode } from '../../validators/approvals'
import type { SessionMode } from '../../validators/sessionModes'
import { getByOwnerId as getSettings } from '../settings'
import { requireFolder, sessionGroup } from './folderContext'
import { grantMembership } from './memberships'
import { resolveSessionModel } from './models'
import { requireOwnedAgent } from './sessionAccess'
import { setApprovalMode as setStateApprovalMode } from './state'

export { duplicate } from './sessionDuplicate'
export { list } from './sessionQueries'
export { get } from './sessionQueries'
export { getSidebarItem } from './sessionQueries'
export { getLogUrls } from './sessionQueries'
export { getStateView } from './sessionQueries'
export { getPermissions } from './sessionQueries'
export { getMode } from './sessionQueries'
export { getMemberMode } from './sessionQueries'
export { update } from './sessionSettings'
export { setModel } from './sessionSettings'
export { setReasoningEffort } from './sessionSettings'
export { setMode } from './sessionSettings'
export { setApprovalMode } from './sessionSettings'
export { revokeApproval } from './sessionSettings'
export { setDisabled } from './sessionSettings'
export { setHidden } from './sessionSettings'
export { _patchEnvironment } from './sessionSettings'
export { removeAll } from './sessionTeardown'
export { remove } from './sessionTeardown'
export { _getWorkspaceContext } from './sessionWorkspace'
export { _getMemberWorkspaceContext } from './sessionWorkspace'
export { _patchSessionLog } from './sessionWorkspace'

export async function create(
  ctx: AuthMutationCtx,
  args: {
    folderId?: Id<'sessionFolders'>
    title?: string
    documentId?: Id<'documents'>
    scheduledTaskId?: Id<'scheduledTasks'>
    taskRunId?: Id<'scheduledTaskRuns'>
    activeAgentId?: Id<'agents'>
    modelId?: string
    reasoningEffort?: string
    mode?: SessionMode
    approvalMode?: ApprovalMode
  },
) {
  if (args.approvalMode === 'unrestricted') requireRole(ctx.role, 'admin')
  const activeAgent = args.activeAgentId
    ? await requireOwnedAgent(ctx, args.activeAgentId)
    : null
  const settings = args.taskRunId ? null : await getSettings(ctx, ctx.userId)

  if (args.folderId) await requireFolder(ctx, args.folderId, ctx.userId)
  const mode = args.mode === 'plan' ? args.mode : undefined
  const now = Date.now()
  const sessionId = await ctx.db.insert('sessions', {
    ownerId: ctx.userId,
    documentId: args.documentId,
    scheduledTaskId: args.scheduledTaskId,
    taskRunId: args.taskRunId,
    folderId: args.folderId,
    title: args.title,
    activeAgentId: args.activeAgentId,
    model: await resolveSessionModel(
      ctx,
      activeAgent?.ownerId ?? ctx.userId,
      args.modelId ?? settings?.recentModel,
    ),
    reasoningEffort: args.reasoningEffort ?? settings?.recentReasoning,
    lastMessageAt: now,
    mode,
  })

  await grantMembership(ctx, {
    sessionId,
    userId: ctx.userId,
    role: 'owner',
    hidden: args.taskRunId || args.documentId ? true : undefined,
    groupKey: sessionGroup(args.folderId),
    lastMessageAt: now,
    title: args.title,
  })

  if (args.activeAgentId) {
    await ctx.db.insert('sessionAgents', {
      sessionId,
      agentId: args.activeAgentId,
      addedBy: ctx.userId,
    })
  }

  if (args.approvalMode === 'unrestricted') {
    await setStateApprovalMode(ctx, sessionId, args.approvalMode)
  }

  return { sessionId }
}
