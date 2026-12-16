import { sha256 } from '@cv/core/sha256'
import { stableStringify } from '@cv/core/stable-json'

import type { Doc } from '../../_generated/dataModel'
import type { MutationCtx, QueryCtx } from '../../_generated/server'
import { minRole } from '../../lib/roles'
import { sharedSessionId } from '../../lib/subagent'
import type { FinishPathRecheck, PathDecision, PathRecheck } from '../../validators/approvals'
import { patchSegmentParts } from '../messageContents'
import { notifyToolApprovals } from '../notifications/records'
import { settleRequest } from '../notifications/requests'
import { getSessionWithWorkspace } from '../session/folderContext'
import { getByOwnerId } from '../settings'
import { agentWithHome } from '../skills/homes'
import { resumeIfSettled } from '../stream/subagents'
import { streamApprovalPolicy } from '../tool/executionApprovals'
import { sessionToolNames } from '../tool/selection'
import { publishReview } from '../workspaceExec/approval'
import { type PendingPart, queuePathRecheck, recheckSegment } from './pendingPathApprovals'

/** Captures the live policy without moving the stream out of its parked state. */
async function approvalScope(ctx: QueryCtx, stream: Doc<'streams'>) {
  const [session, agent, invoker] = await Promise.all([
    getSessionWithWorkspace(ctx, stream.sessionId),
    agentWithHome(ctx, stream.agentId),
    ctx.db.get(stream.invokedBy),
  ])

  if (!session || !agent || !minRole(invoker?.role, 'admin')) {
    return null
  }
  if (
    session.settings?.disabled || session.sessionFilesPending
    || session.contextLock
  ) {
    return null
  }
  if (agent.fileOperationId || agent.home?.operationId) {
    return null
  }

  const root = sharedSessionId(session)
  const [policy, settings, parent, names] = await Promise.all([
    streamApprovalPolicy(ctx, stream),
    getByOwnerId(ctx, agent.ownerId),
    ctx.db.get(root),
    sessionToolNames(ctx, session._id, agent, stream.invokedBy),
  ])

  return {
    session: {
      _id: session._id,
      parent: session.parent,
      workspace: session.workspace,
    },
    agent: {
      _id: agent._id,
      ownerId: agent.ownerId,
      homeId: agent.homeId,
      home: agent.home,
    },
    root,
    names,
    policy,
    plan: parent?.mode === 'plan',
    shell: agent.shell || settings?.shell,
    allowInteractiveShells: settings?.allowInteractiveShells ?? false,
  }
}

export async function pathRecheckSnapshot(ctx: QueryCtx, args: PathRecheck) {
  const segment = await recheckSegment(ctx, args)
  if (!segment) return null
  const scope = await approvalScope(ctx, segment.stream)
  if (!scope) return null

  const calls = await Promise.all(segment.calls.map(async (part) => ({
    id: part.toolCallId,
    approvalId: part.approval.id,
    name: part.type.slice(5),
    input: part.input,
    inputKey: await sha256(stableStringify([part.type, part.input])),
  })))

  return { scope, calls, policyKey: await sha256(stableStringify(scope)) }
}

function applyDecision(part: PendingPart, decision?: PathDecision) {
  const {
    approvalRecheck: _claim,
    approvalPaths: _paths,
    approvalAgentPaths: _agentPaths,
    approvalShellReview: _shellReview,
    approvalRecheckHold: _hold,
    ...rest
  } = part
  if (decision?.approved) {
    return {
      ...rest,
      state: 'approval-responded',
      approval: { id: part.approval.id, approved: true, source: 'path' },
    }
  }
  return {
    ...rest,
    approvalPathStatus: decision ? decision.status : 'analysis',
    ...(decision?.paths.length && { approvalPaths: decision.paths }),
    ...(decision?.agentPaths?.length && { approvalAgentPaths: decision.agentPaths }),
    ...(decision?.hold && { approvalRecheckHold: decision.hold }),
  }
}

/** Settles still-owned requests and resumes the stream once its other waits are clear. */
export async function finishPathRecheck(
  ctx: MutationCtx,
  args: FinishPathRecheck,
) {
  const segment = await recheckSegment(ctx, args)
  if (!segment) return
  const { stream, row, calls } = segment

  const scope = args.decisions && await approvalScope(ctx, stream)
  const current = scope
    && await sha256(stableStringify(scope)) === args.policyKey
  if (scope && !current) {
    await queuePathRecheck(ctx, stream, scope.policy.sessionPaths, {
      previousToken: args.token,
      callIds: new Set(calls.map((part) => part.toolCallId)),
    })
    return
  }

  const decisions = current ? args.decisions : undefined
  const parts = [...row.parts]
  for (const part of calls) {
    const decision = decisions?.find((item) =>
      item.id === part.toolCallId && item.approvalId === part.approval.id
    )
    const matches = decision
      && decision.inputKey
        === await sha256(stableStringify([part.type, part.input]))
    const verified = matches ? decision : undefined
    parts[parts.indexOf(part)] = applyDecision(part, verified)
    if (verified?.approved) {
      await settleRequest(ctx, {
        streamId: stream._id,
        messageId: args.messageId,
        contentId: row._id,
        toolCallId: part.toolCallId,
      })
    }
  }

  await patchSegmentParts(ctx, args.messageId, row, parts)
  if (stream.execApprovalPending) await publishReview(ctx, stream, row, parts)
  if (stream.state.phase === 'awaiting_approval') {
    const session = await ctx.db.get(stream.sessionId)
    if (session) {
      await notifyToolApprovals(ctx, stream, sharedSessionId(session))
    }
  }

  if (stream.state.phase === 'awaiting_input' || stream.state.phase === 'awaiting_approval') {
    await resumeIfSettled(ctx, stream, parts)
  }
}
