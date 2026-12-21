import type { ApprovalHold } from '@cv/core/approval-presentation'
import { requestsHostShell } from '@cv/core/shell/access-request'
import { hasPendingToolApprovals } from '@cv/core/utils/tool-parts'
import { acceptsExecApproval, hasRunnableScriptDecision } from '@cv/core/workspace/exec'
import type { PathApprovalStatus } from '@cv/core/workspace/path-policy'

import type { Doc } from '../../_generated/dataModel'
import { error } from '../../errors'
import type { AuthMutationCtx } from '../../functions'
import { requireRole } from '../../functions'
import type { ShellHostReview } from '../../lib/tool/shellHostApproval'
import { projectKey, type ShellPathReview } from '../../lib/tool/shellPathApproval'
import type { ApproveToolArgs } from '../../validators/messages'
import { getProcessingSegmentRow, patchSegmentParts } from '../messageContents'
import { settleRequest } from '../notifications/requests'
import { getSessionWithWorkspace } from '../session/folderContext'
import * as Memberships from '../session/memberships'
import { APPROVAL_LEASE_MS } from '../stream/lifecycle'
import { resumeIfSettled } from '../stream/subagents'
import { sessionToolEnabled } from '../tool/selection'
import { publishReview } from '../workspaceExec/approval'
import { type ApprovedTool, rememberAgentApproval, rememberApproval } from './approvalMemory'
import { recheckChatPaths } from './pendingPathApprovals'

type ApprovalResponse = Pick<
  ApproveToolArgs,
  | 'toolCallId'
  | 'approvalId'
  | 'approved'
  | 'reason'
  | 'note'
  | 'shellPrefixes'
  | 'remember'
  | 'rememberAgent'
>

type ApprovalPart = {
  type?: string
  input?: unknown
  state?: string
  approvalRecheck?: string
  approvalRecheckHold?: ApprovalHold
  approvalPaths?: string[]
  approvalAgentPaths?: string[]
  approvalPathStatus?: PathApprovalStatus
  approvalSessionRoot?: string
  approvalHostReview?: ShellHostReview
  approvalShellReview?: ShellPathReview
  approvalSensitivePaths?: string[]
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

  const { parts, matched, hasPendingApprovals } = patchToolApproval(
    row.parts,
    args,
  )
  const paths = await rememberToolDecision(ctx, session, stream, matched, args)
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

  if (paths?.length) {
    await recheckChatPaths(ctx, session.parent?.sessionId ?? session._id, paths)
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

async function rememberToolDecision(
  ctx: AuthMutationCtx,
  session: Awaited<ReturnType<typeof resolveApprovalSession>>,
  stream: Doc<'streams'>,
  matched: ApprovedTool,
  { approvalId, approved, remember, rememberAgent }: ApproveToolArgs,
) {
  if (
    rememberAgent
    && (!approved || remember || !approvalId || rememberAgent.agentId !== stream.agentId)
  ) error('This approval option is no longer available', 409)

  const hostRequest = matched.toolName === 'shell' && requestsHostShell(matched.input)
  if (approved && hostRequest) {
    const root = session.parent ? await ctx.db.get(session.parent.sessionId) : session
    if (
      !approvalId || !matched.hostReview || !root || root.mode === 'plan'
      || matched.hostReview.workspace !== projectKey(session.workspace)
    ) {
      error('This shell access request has changed. Request approval again.', 409)
    }
  }

  if (approved && (remember || rememberAgent) && matched.sensitivePaths?.length) {
    error('Sensitive file approvals apply to this request only', 409)
  }

  const combined = !!matched.shellAccess?.prefixes.length
  if (!approved || (!remember && !rememberAgent && !combined)) return
  if (combined) {
    const root = session.parent ? await ctx.db.get(session.parent.sessionId) : session
    if (
      !root || root.mode === 'plan'
      || matched.shellAccess?.workspace !== projectKey(session.workspace)
    ) error('This approval option is no longer available', 409)
  }
  const agent = await ctx.db.get(stream.agentId)
  const enabled = agent && await sessionToolEnabled(
    ctx,
    session._id,
    agent,
    stream.invokedBy,
    matched.toolName,
  )
  if (!enabled) {
    if (hostRequest || rememberAgent || combined) {
      error('This approval option is no longer available', 409)
    }
    return
  }
  if (rememberAgent) {
    return rememberAgentApproval(ctx, session, matched, agent, rememberAgent)
  }
  if (remember) return rememberApproval(ctx, session, matched, remember)
}

function shellPathAccess(part: ApprovalPart, args: ApprovalResponse) {
  const review = part.approvalShellReview
  const prefixes = args.shellPrefixes ?? []
  if (!review && !prefixes.length) return
  if (!args.approved && !prefixes.length) return

  const sensitive = !!review?.sensitivePaths?.length
  const eligible = review && args.approved && (!prefixes.length || args.approvalId)
    && part.type === 'tool-shell' && !part.approvalRecheckHold
    && (sensitive || part.approvalPaths?.includes(review.cwd))
    && (!sensitive || (!args.remember && !args.rememberAgent))
    && (!args.remember || args.remember === 'paths')
    && (!args.rememberAgent || args.rememberAgent.list === 'paths')
    && prefixes.every(prefix => review.prefixes.includes(prefix))
  if (!eligible) error('This approval option is no longer available', 409)

  return {
    ...review,
    prefixes: [...new Set(prefixes)],
    once: !args.remember && !args.rememberAgent,
  }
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
    if (args.approvalId && typed.approval.id !== args.approvalId) return part
    if (typed.approvalRecheck && args.approved) {
      error('Approval is being rechecked', 409)
    }

    const shellAccess = shellPathAccess(typed, args)
    matched = {
      shellAccess,
      toolName: typed.type?.replace(/^tool-/, '') ?? '',
      input: typed.input,
      paths: typed.approvalPaths,
      sensitivePaths: typed.approvalSensitivePaths,
      agentPaths: typed.approvalAgentPaths,
      pathStatus: typed.approvalPathStatus,
      recheckHold: typed.approvalRecheckHold,
      sessionRoot: typed.approvalSessionRoot,
      hostReview: typed.approvalHostReview,
    }
    const note = args.note?.trim()
    const { approvalRecheck: _checking, ...answered } = typed
    return {
      ...answered,
      ...(shellAccess && { shellAccess }),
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
