import { APPROVAL_ACTION_LABELS } from '@cv/core/approval-presentation'
import type { NotificationApprovalOption } from '@cv/core/notification-actions'
import { shellRetry } from '@cv/core/shell/retry'
import * as ToolNames from '@cv/core/tool-names'
import { isPendingToolApproval } from '@cv/core/utils/tool-parts'
import { acceptsExecApproval } from '@cv/core/workspace/exec'
import type { PathApprovalStatus } from '@cv/core/workspace/path-policy'
import { aliasSessionPath } from '@cv/core/workspace/scoped-path'

import type { Doc } from '../../_generated/dataModel'
import { error } from '../../errors'
import { type AuthMutationCtx, type AuthQueryCtx, requireRole } from '../../functions'
import { minRole } from '../../lib/roles'
import { approvalHold, toolRememberOption } from '../../lib/tool/approvalPolicy'
import type { ShellRetryReview } from '../../lib/tool/shellRetryApproval'
import type { NotificationApprovalAction } from '../../validators/notifications'
import { approveTool } from '../chat/approvals'
import { getProcessingSegmentRow } from '../messageContents'
import { getSessionWithWorkspace } from '../session/folderContext'
import { getMembership } from '../session/memberships'
import { getApprovals } from '../session/state'

type ApprovalPart = {
  type: `tool-${string}`
  state: 'approval-requested'
  input?: unknown
  toolCallId: string
  approval: { id: string }
  approvalRecheck?: string
  approvalRecheckHold?: 'sandbox' | 'plan'
  approvalPathStatus?: PathApprovalStatus
  approvalPaths?: string[]
  approvalSessionRoot?: string
  approvalRetryReview?: ShellRetryReview
}

/** Resolves the exact invocation, never a later request in the same session. */
async function pendingRequest(
  ctx: AuthQueryCtx | AuthMutationCtx,
  notification: Doc<'notifications'>,
) {
  const target = notification.approval
  if (!target || notification.kind !== 'approval_required') return null

  const stream = await ctx.db.get(target.streamId)
  if (!stream || stream.leaseExpiresAt < Date.now()) return null
  if (
    stream.state.phase !== 'awaiting_approval'
    && !acceptsExecApproval(stream)
  ) return null
  if (stream.state.processingMessageId !== target.messageId) return null

  const row = await getProcessingSegmentRow(ctx, stream)
  if (!row || row._id !== target.contentId) return null

  const part = row.parts.find((part) => {
    if (!isPendingToolApproval(part)) return false
    const candidate = part as ApprovalPart
    return (
      candidate.toolCallId === target.toolCallId
      && candidate.approval?.id === target.approvalId
    )
  }) as ApprovalPart | undefined

  if (!part) return null

  const session = await getSessionWithWorkspace(ctx, stream.sessionId)
  if (!session) return null

  const rootId = session.parent?.sessionId ?? session._id
  if (rootId !== notification.sessionId) return null
  if (!(await getMembership(ctx, rootId, ctx.userId))) return null

  return { session, part }
}

type PendingRequest = NonNullable<Awaited<ReturnType<typeof pendingRequest>>>

/** Uses the same holds and remember scopes as the approval picker. */
async function requestOptions(
  ctx: AuthQueryCtx | AuthMutationCtx,
  { session, part }: PendingRequest,
) {
  const toolName = part.type.slice(5)
  const retry = toolName === ToolNames.SHELL_TOOL_NAME
    ? shellRetry(part.input)
    : undefined
  const options: NotificationApprovalOption[] = [{
    action: 'allow',
    label: APPROVAL_ACTION_LABELS.once,
  }]
  const hold = part.approvalRecheckHold ?? approvalHold(
    toolName,
    part.input,
    session.mode,
    part.approvalPathStatus,
  )
  const [approvals, root] = await Promise.all([
    getApprovals(ctx, session._id),
    retry && session.parent ? ctx.db.get(session.parent.sessionId) : session,
  ])
  const remembered = toolRememberOption({
    toolName,
    input: part.input,
    approvals,
    hold,
    mode: root?.mode,
    paths: part.approvalPaths?.map(path =>
      aliasSessionPath(path, part.approvalSessionRoot)
    ),
    retryReview: part.approvalRetryReview,
  })
  if (remembered) {
    options.push({
      action: 'allow-session',
      label: APPROVAL_ACTION_LABELS.session,
      details: remembered.details,
    })
  }
  options.push({ action: 'deny', label: APPROVAL_ACTION_LABELS.decline })

  return { options, remember: remembered?.remember }
}

/** Enriches inbox entries reactively so settled requests lose their buttons. */
export async function withApprovalActions(
  ctx: AuthQueryCtx,
  notification: Doc<'notifications'>,
) {
  const request = await pendingRequest(ctx, notification)
  const reviewable = request && !request.part.approvalRecheck
  const approvalActions = reviewable && minRole(ctx.role, 'admin')
    ? (await requestOptions(ctx, request)).options
    : []
  return {
    ...notification,
    approvalPending: Boolean(reviewable),
    approvalActions,
  }
}

/** Applies one authorized response, safely ignoring duplicate or stale clicks. */
export async function respondApproval(
  ctx: AuthMutationCtx,
  notification: Doc<'notifications'>,
  action: NotificationApprovalAction,
) {
  requireRole(ctx.role, 'admin')
  const request = await pendingRequest(ctx, notification)
  if (!request) return 'stale' as const
  if (request.part.approvalRecheck && action !== 'deny') {
    error('Approval is being rechecked', 409)
  }

  const { options, remember } = await requestOptions(ctx, request)
  if (!options.some((option) => option.action === action)) {
    error('This approval option is no longer available', 409)
  }

  await approveTool(ctx, {
    sessionId: notification.sessionId,
    ...(request.session.parent ? { childSessionId: request.session._id } : {}),
    toolCallId: request.part.toolCallId,
    approvalId: request.part.approval.id,
    approved: action !== 'deny',
    ...(action === 'allow-session' ? { remember } : {}),
    ...(action === 'deny' ? { reason: 'Declined by user.' } : {}),
  })

  return 'applied' as const
}
