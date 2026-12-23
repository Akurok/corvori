import { PLAN_TOOL_TOGGLE } from '@cv/core/const'
import * as ToolNames from '@cv/core/tool-names'
import { type ApprovedPlanPart, type PlanPresentationPart, preservePlanPresentationParts } from '@cv/core/utils/presented-plan'
import { applyEdits } from '@cv/core/workspace/edit'

import type { Doc, Id } from '../_generated/dataModel'
import type { MutationCtx } from '../_generated/server'
import { error } from '../errors'
import { type AuthMutationCtx, type AuthQueryCtx, requireRole } from '../functions'
import { minRole } from '../lib/roles'
import type { EditPlanReview, PlanExecution, PlanRevision } from '../validators/plans'
import { assertPlanContentCap } from './caps'
import { reserveStream } from './chat/reserve'
import { getProcessingSegmentRow, insertMessage, invalidateCompletedHistory } from './messageContents'
import { getStreamPresentation } from './planPresentationParts'
import { getBySession, type PlanEdit, upsert } from './plans'
import { getSessionWithWorkspace } from './session/folderContext'
import { getActiveStream, getMember, requireEnabled, requireMember } from './session/memberships'
import { ownsExecution } from './stream/execution'

type PlanUpdate = { content: string } | { edits: PlanEdit[] }
type PlanChange = PlanExecution & PlanUpdate

function requireContent(content: string) {
  if (!content.trim()) error('The plan is empty', 400)
  assertPlanContentCap(content)
}

function updatedContent(plan: Doc<'plans'> | null, change: PlanUpdate) {
  if ('content' in change) return change.content
  if (!plan) error('No plan exists yet. Create one with write_plan first.', 400)
  return applyEdits(plan.content, change.edits, 'the plan')
}

async function planCall(ctx: MutationCtx, change: PlanChange) {
  const stream = await ctx.db.get(change.streamId)
  if (!ownsExecution(stream, change)) error('Plan invocation is no longer active', 409)
  const session = await getSessionWithWorkspace(ctx, stream.sessionId)
  if (!session || session.parent || session.mode !== 'plan') {
    error('Only the main agent can update a plan in plan mode', 403)
  }
  const [agent, invoker, row] = await Promise.all([
    ctx.db.get(stream.agentId),
    ctx.db.get(stream.invokedBy),
    getProcessingSegmentRow(ctx, stream),
  ])
  requireEnabled(session)
  if (!agent?.tools?.includes(PLAN_TOOL_TOGGLE) || !minRole(invoker?.role, 'admin')) {
    error('Planning tools are no longer enabled', 403)
  }
  const tool = 'content' in change
    ? ToolNames.WRITE_PLAN_TOOL_NAME
    : ToolNames.EDIT_PLAN_TOOL_NAME
  const child = row?.parts.find((part) => isPlanCall(part, change.toolCallId, tool))
  if (!row || !child) error('Plan updates must run through exec', 403)
  return { stream, row, child }
}

function isPlanCall(
  part: unknown,
  id: string,
  tool: string,
): part is { scriptId: string } {
  if (!part || typeof part !== 'object' || !('type' in part)) return false
  return part.type === `tool-${tool}` && 'toolCallId' in part && part.toolCallId === id
    && 'scriptId' in part && typeof part.scriptId === 'string'
}

/** Commits the draft, its visible snapshot, and the exec receipt together. */
export async function applyToolChange(ctx: MutationCtx, change: PlanChange) {
  const { stream, row, child } = await planCall(ctx, change)
  const plan = await getBySession(ctx, stream.sessionId)
  const previous = await getStreamPresentation(ctx, stream._id, row)
  if (previous?.callIds.includes(change.toolCallId)) return

  const content = updatedContent(plan, change)
  requireContent(content)
  const snapshot = await saveToolSnapshot(ctx, row, content, change, previous)
  await upsert(ctx, stream.sessionId, content, {
    status: 'draft',
    dirty: 'content' in change ? false : plan?.dirty,
    currentPresentationId: snapshot,
  })
  const part: PlanPresentationPart = {
    type: 'plan-presentation',
    presentationId: snapshot,
    afterToolCallId: child.scriptId,
  }
  const output = 'content' in change ? 'Plan saved.' : 'Plan updated.'
  const settled = row.parts.map(entry =>
    entry === child
      ? { ...child, state: 'output-available', output }
      : entry
  )
  const parts = previous
    ? settled
    : preservePlanPresentationParts([...row.parts, part], settled)
  await ctx.db.patch(row._id, { parts, transcriptSizeBytes: undefined })
}

async function saveToolSnapshot(
  ctx: MutationCtx,
  row: Doc<'messageContents'>,
  content: string,
  { toolCallId, streamId }: PlanExecution,
  previous: Doc<'planPresentations'> | null,
) {
  if (previous) {
    await ctx.db.patch(previous._id, {
      content,
      revision: previous.revision + 1,
      callIds: [...previous.callIds, toolCallId],
    })
    return previous._id
  }
  return ctx.db.insert('planPresentations', {
    sessionId: row.sessionId,
    messageId: row.messageId,
    version: row.version,
    content,
    revision: 1,
    status: 'draft',
    streamId,
    callIds: [toolCallId],
  })
}

export async function getReview(
  ctx: AuthQueryCtx,
  { presentationId }: { presentationId: Id<'planPresentations'> },
) {
  const snapshot = await ctx.db.get(presentationId)
  if (!snapshot) return null
  const member = await getMember(ctx, snapshot.sessionId, ctx.userId)
  if (!member) return null
  const { session } = member
  const [plan, stream, message] = await Promise.all([
    getBySession(ctx, snapshot.sessionId),
    getActiveStream(ctx, snapshot.sessionId),
    ctx.db.get(snapshot.messageId),
  ])
  const current = session.mode === 'plan' && snapshot.status === 'draft'
    && plan?.currentPresentationId === snapshot._id
    && message?.selectedVersion === snapshot.version
  const ready = current && !stream && message?.status === 'done'
    && !session.settings?.disabled && !session.contextLock && !session.sessionFilesPending
  const agentActive = message?.sender.type === 'agent'
    && session.activeAgentId === message.sender.id
  return {
    content: snapshot.content,
    revision: snapshot.revision,
    current,
    canEdit: ready,
    canApprove: ready && agentActive && minRole(ctx.role, 'admin'),
  }
}

async function requireCurrentReview(ctx: AuthMutationCtx, revision: PlanRevision) {
  const snapshot = await ctx.db.get(revision.presentationId)
  if (!snapshot) error('This plan is no longer available', 404)
  const { session } = await requireMember(ctx, snapshot.sessionId, ctx.userId)
  requireEnabled(session)
  const [plan, message, stream] = await Promise.all([
    getBySession(ctx, session._id),
    ctx.db.get(snapshot.messageId),
    getActiveStream(ctx, session._id),
  ])
  if (snapshot.revision !== revision.revision) {
    error('This plan has changed. Reopen it and try again.', 409)
  }
  if (
    session.mode !== 'plan' || snapshot.status !== 'draft'
    || plan?.currentPresentationId !== snapshot._id
    || message?.selectedVersion !== snapshot.version
  ) {
    error('This plan is no longer awaiting review', 409)
  }
  if (stream || message.status !== 'done') {
    error('Wait for the current turn to finish', 409)
  }
  return { snapshot, plan, message, session }
}

export async function editReview(ctx: AuthMutationCtx, args: EditPlanReview) {
  const { snapshot, plan, message } = await requireCurrentReview(ctx, args)
  requireContent(args.content)
  await ctx.db.patch(plan._id, {
    content: args.content,
    dirty: true,
    updatedAt: Date.now(),
  })
  await ctx.db.patch(snapshot._id, {
    content: args.content,
    revision: snapshot.revision + 1,
  })
  await invalidateCompletedHistory(ctx, message)
}

export async function approveReview(ctx: AuthMutationCtx, args: PlanRevision) {
  requireRole(ctx.role, 'admin')
  const previous = await ctx.db.get(args.presentationId)
  if (previous?.status === 'approved' && previous.revision === args.revision) {
    await requireMember(ctx, previous.sessionId, ctx.userId)
    return
  }
  const { snapshot, plan, message, session } = await requireCurrentReview(ctx, args)
  if (message.sender.type !== 'agent' || session.activeAgentId !== message.sender.id) {
    error('The presenting agent is no longer active', 409)
  }
  const approved = { content: snapshot.content, status: 'approved' } as const
  await ctx.db.patch(snapshot._id, { status: 'approved' })
  await ctx.db.patch(plan._id, {
    ...approved,
    dirty: false,
    currentPresentationId: undefined,
  })
  await ctx.db.patch(session._id, { mode: undefined })

  const boundaryId = await recordApprovedPlan(ctx, snapshot, message.sender)
  const stream = await reserveStream(ctx, {
    sessionId: session._id,
    agentId: message.sender.id,
    invokedBy: ctx.userId,
    boundaryId,
    command: { kind: 'invoke' },
  })
  if (!stream) error('Could not start the approved plan', 409)
}

async function recordApprovedPlan(
  ctx: MutationCtx,
  snapshot: Doc<'planPresentations'>,
  sender: Doc<'messages'>['sender'],
) {
  const presentationId = await ctx.db.insert('planPresentations', {
    sessionId: snapshot.sessionId,
    messageId: snapshot.messageId,
    version: 1,
    content: snapshot.content,
    revision: snapshot.revision,
    status: 'approved',
    callIds: [],
  })
  const part: ApprovedPlanPart = { type: 'plan-approval', presentationId }
  const { messageId } = await insertMessage(ctx, {
    sessionId: snapshot.sessionId,
    sender,
    role: 'system',
    status: 'done',
    hidden: true,
    type: 'mode',
    extra: { from: 'plan', to: 'normal' },
  }, [
    {
      type: 'text',
      text:
        'The user approved this plan. Plan mode is over. Proceed with implementation.\n\n',
    },
    part,
  ])
  await ctx.db.patch(presentationId, { messageId })
  return messageId
}
