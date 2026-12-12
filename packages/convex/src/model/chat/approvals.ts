import * as ToolNames from '@cv/core/tool-names'
import { hasPendingToolApprovals } from '@cv/core/utils/tool-parts'

import { acceptsExecApproval, hasRunnableScriptDecision } from '@cv/core/workspace/exec'
import type { Doc } from '../../_generated/dataModel'
import { error } from '../../errors'
import type { AuthMutationCtx } from '../../functions'
import { requireRole } from '../../functions'
import type { ApproveToolArgs } from '../../validators/messages'
import { getProcessingSegmentRow, patchSegmentParts } from '../messageContents'
import { settleRequest } from '../notifications/requests'
import { applyModeTransition, snapshotPresentedPlan } from '../plans'
import { getSessionWithWorkspace } from '../session/folderContext'
import * as Memberships from '../session/memberships'
import { APPROVAL_LEASE_MS } from '../stream/lifecycle'
import { resumeIfSettled } from '../stream/subagents'
import { sessionToolEnabled } from '../tool/selection'
import { publishReview } from '../workspaceExec/approval'
import { type ApprovedTool, rememberApproval } from './approvalMemory'
import { recheckChatPaths } from './pendingPathApprovals'

type ApprovalResponse = Pick<
  ApproveToolArgs,
  'toolCallId' | 'approved' | 'reason' | 'note'
>

type ApprovalPart = {
  type?: string
  input?: unknown
  state?: string
  approvalRecheck?: string
  approvalPaths?: string[]
  approval?: { id?: string; reason?: string; approved?: boolean; note?: string }
}

export async function approveTool(ctx: AuthMutationCtx, args: ApproveToolArgs) {
  requireRole(ctx.role, 'admin')

  const session = await resolveApprovalSession(ctx, args)

  const stream = await Memberships.getActiveStream(ctx, session._id)
  if (!stream) error('No tool approval is pending', 409)
  const parked = stream.state.phase === 'awaiting_approval'
  if (!parked && !acceptsExecApproval(stream)) {
    error('No tool approval is pending', 409)
  }

  const message = stream.state.processingMessageId
    && await ctx.db.get(stream.state.processingMessageId)
  if (!message) error('Message not found', 404)

  const row = await getProcessingSegmentRow(ctx, stream)
  if (!row) error('Message not found', 404)

  if (
    !parked && !row.parts.some(part => {
      const child = part as { scriptId?: string; toolCallId?: string }
      return !!child.scriptId && child.toolCallId === args.toolCallId
    })
  ) error('No workspace approval is pending', 409)

  const { parts: answered, matched, hasPendingApprovals } = patchToolApproval(
    row.parts,
    args,
  )
  const parts = matched.toolName === ToolNames.EXIT_PLAN_MODE_TOOL_NAME
    ? await snapshotPresentedPlan(ctx, session._id, answered, args.toolCallId)
    : answered

  await patchSegmentParts(ctx, message._id, row, parts)
  if (stream.execApprovalPending) {
    await publishReview(ctx, stream, row, parts)
  }
  await settleRequest(ctx, {
    streamId: stream._id,
    messageId: stream.state.processingMessageId!,
    contentId: row._id,
    toolCallId: args.toolCallId,
  })

  const agent = await ctx.db.get(stream.agentId)
  const legacyPlan = ToolNames.isLegacyPlanModeTool(matched.toolName)
  const approvedEnabledTool = args.approved && agent
    && (!legacyPlan || !session.parent)
    && await sessionToolEnabled(
      ctx,
      session._id,
      agent,
      stream.invokedBy,
      legacyPlan ? ToolNames.WRITE_PLAN_TOOL_NAME : matched.toolName,
    )
  if (approvedEnabledTool) {
    await applyPlanModeTransition(ctx, stream, matched.toolName)
  }
  if (approvedEnabledTool && args.remember) {
    const paths = await rememberApproval(ctx, session, matched, args.remember)
    if (paths?.length) {
      await recheckChatPaths(ctx, session.parent?.sessionId ?? session._id, paths)
    }
  }

  if (!parked) {
    if (
      stream.state.phase === 'awaiting_input'
      && hasRunnableScriptDecision(parts)
    ) await resumeIfSettled(ctx, stream, parts)
    return
  }
  if (hasPendingApprovals && !hasRunnableScriptDecision(parts)) {
    await ctx.db.patch(stream._id, {
      attempt: 0,
      leaseExpiresAt: Date.now() + APPROVAL_LEASE_MS,
    })
    return
  }

  // Resume the session that owns the approved call
  await resumeIfSettled(ctx, stream, parts)
}

/**
 * Locks the plan and returns the session to normal mode if approving
 * exit_plan_mode. Does the inverse if approving enter_plan_mode.
 */
export async function applyPlanModeTransition(
  ctx: AuthMutationCtx,
  stream: Doc<'streams'>,
  toolName: string,
) {
  if (
    toolName !== ToolNames.ENTER_PLAN_MODE_TOOL_NAME
    && toolName !== ToolNames.EXIT_PLAN_MODE_TOOL_NAME
  ) {
    return
  }
  await applyModeTransition(ctx, stream.sessionId, toolName, stream._id)
}

export function patchToolApproval(parts: unknown[], args: ApprovalResponse) {
  let matched: ApprovedTool | undefined
  const next = parts.map((part) => {
    if (typeof part !== 'object' || part === null) return part
    if (!('toolCallId' in part) || part.toolCallId !== args.toolCallId) {
      return part
    }

    const typed = part as ApprovalPart

    if (typed.state !== 'approval-requested') return part
    if (!typed.approval?.id) return part
    if (typed.approvalRecheck && args.approved) {
      error('Approval is being rechecked', 409)
    }

    matched = {
      toolName: typed.type?.replace(/^tool-/, '') ?? '',
      input: typed.input,
      paths: typed.approvalPaths,
    }
    const note = args.note?.trim()
    const { approvalRecheck: _checking, ...answered } = typed
    return {
      ...answered,
      state: args.approved ? 'approval-responded' : 'output-denied',
      approval: {
        id: typed.approval.id,
        approved: args.approved,
        ...(args.reason && { reason: args.reason }),
        ...(note && { note }),
      },
    }
  })

  if (!matched) error('Tool approval not found', 404)
  return {
    parts: next,
    matched,
    hasPendingApprovals: hasPendingToolApprovals(next),
  }
}

async function resolveApprovalSession(
  ctx: AuthMutationCtx,
  args: ApproveToolArgs,
) {
  const { session: parentSession } = await Memberships.requireMember(
    ctx,
    args.sessionId,
    ctx.userId,
  )

  const session = args.childSessionId
    ? await getSessionWithWorkspace(ctx, args.childSessionId)
    : parentSession
  if (!session) error('Not found', 404)
  const unrelatedChild = args.childSessionId
    && session.parent?.sessionId !== args.sessionId
  if (unrelatedChild) {
    error('Not found', 404)
  }

  return session
}
