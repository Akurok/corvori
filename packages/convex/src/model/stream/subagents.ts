import * as ToolNames from '@cv/core/tool-names'
import { hasPendingQuestions, isPendingAskPart } from '@cv/core/utils/ask'
import { hasPendingToolApprovals } from '@cv/core/utils/tool-parts'
import { failYieldParts, hasPendingYield } from '@cv/core/utils/yield'
import { hasRunnableScriptDecision, pendingExecScript } from '@cv/core/workspace/exec'
import { canDelegate } from '../documents/tools'
import { scheduleProbe } from '../workspaceExec/lifecycle'

import type { Doc } from '../../_generated/dataModel'
import type { MutationCtx } from '../../_generated/server'
import { error } from '../../errors'
import { pendingTaskParts, type SubagentReportPart, type SubagentReportStatus } from '../../lib/subagent'
import type { SuspendStreamStepArgs } from '../../validators/streams'
import { resolveSpawnableAgents } from '../agent/subagents'
import { queuePathRecheck } from '../chat/pendingPathApprovals'
import { getProcessingSegmentRow, insertMessage, patchSegmentParts } from '../messageContents'
import { notifyQuestions, notifyToolApprovals } from '../notifications/records'
import { getStreamPresentation } from '../planPresentationParts'
import { withModelParts } from '../promptEvaluation/messageParts'
import { getSessionWithWorkspace } from '../session/folderContext'
import { getActiveStream } from '../session/memberships'
import { getApprovals } from '../session/state'
import { sessionToolNames } from '../tool/selection'
import { ownsExecution } from './execution'
import { scheduleStream } from './execution'
import { APPROVAL_LEASE_MS, reserveInvokeTurn } from './lifecycle'
import { _recordStep, isApprovedToolAwaitingExecution } from './lifecycleProgress'
import { finishDirectSleeps, nextSleepDeadline, parkSleep, scheduleSleepWake } from './sleep'
import { honorSoftStop } from './stop'
import { spawnChildForTask } from './subagentTasks'
import { requestYield } from './yieldRequest'

/** Reports stay under the segment split budget. The full transcript lives in the child session. */
const REPORT_MAX_CHARS = 32 * 1024

export type SuspendStepResult = 'suspended' | 'continue' | 'abort' | 'plan-ready'

/**
 * Handles a step with pending tasks, questions, approvals, timers, or a handoff.
 *
 * Parent sessions: spawns a background child session for a valid task call
 * and settles the part right away with a started acknowledgment that the
 * model sees (invalid ones settle as errors). The child reports back later
 * via deliverChildReport. A timer parks the stream once no script can run.
 *
 * Sub-agent approvals park the child while the parent session collects responses.
 */
export async function _suspendStep(
  ctx: MutationCtx,
  { streamId, generation, execBlocked, finishPlanReview }: SuspendStreamStepArgs,
): Promise<SuspendStepResult> {
  const stream = await ctx.db.get(streamId)
  if (!ownsExecution(stream, { streamId, generation })) return 'abort'
  if (await honorSoftStop(ctx, stream)) return 'abort'

  const session = await getSessionWithWorkspace(ctx, stream.sessionId)
  const row = await getProcessingSegmentRow(ctx, stream)
  if (!session || !row) return 'abort'

  let parts = row.parts
  const pending = pendingTaskParts(parts).filter(part => !('scriptId' in part))
  if (!session.parent && pending.length > 0) {
    const agent = await ctx.db.get(stream.agentId)
    const tools = agent
      ? await sessionToolNames(ctx, session._id, agent, stream.invokedBy)
      : []
    const spawnable = agent && tools.includes(ToolNames.TASK_TOOL_NAME)
      ? await resolveSpawnableAgents(ctx, agent)
      : []
    for (const part of pending) {
      parts = await spawnChildForTask(ctx, {
        stream,
        session,
        spawnable,
        parts,
        part,
      })
    }
    await patchSegmentParts(ctx, stream.state.processingMessageId, row, parts)
  }

  if (!session.parent && hasPendingQuestions(parts)) {
    const agent = await ctx.db.get(stream.agentId)
    const names = agent
      ? await sessionToolNames(ctx, session._id, agent, stream.invokedBy)
      : []
    if (!names.includes(ToolNames.ASK_TOOL_NAME)) {
      parts = parts.map((part) =>
        isPendingAskPart(part)
          ? {
            ...part,
            state: 'output-error',
            errorText: 'Ask questions is no longer enabled.',
          }
          : part
      )
      await patchSegmentParts(ctx, stream.state.processingMessageId, row, parts)
    }
  }

  parts = await finishDirectSleeps(ctx, stream, row, parts)
  const wakeAt = nextSleepDeadline(parts)
  const execPending = parts.some(pendingExecScript)
  const approvedCallPending = parts.some(isApprovedToolAwaitingExecution)
  const canSettle = wakeAt === undefined && !session.parent
    && !execPending && !approvedCallPending
    && !hasPendingQuestions(parts) && !hasPendingToolApprovals(parts)
  const yieldPending = hasPendingYield(parts)
  const savedPlan = canSettle && finishPlanReview
    ? await getStreamPresentation(ctx, streamId, row)
    : null
  if (savedPlan) {
    if (yieldPending) {
      const settled = failYieldParts(parts, 'The plan is ready for user review.')
      await patchSegmentParts(ctx, stream.state.processingMessageId, row, settled)
    }
    return 'plan-ready'
  }
  if (canSettle && yieldPending) {
    const outcome = await requestYield(ctx, { stream, session, row, parts })
    if (outcome.parked) return 'suspended'
    parts = outcome.parts
  }

  if (!session.parent && hasPendingQuestions(parts)) {
    await _recordStep(ctx, { streamId, generation, interruptible: false })
    await park(ctx, stream, 'awaiting_input')
    await scheduleSleepWake(ctx, stream, wakeAt)
    if (execPending) {
      await scheduleProbe(ctx, { streamId, generation })
    }
    return 'suspended'
  }

  if (hasPendingToolApprovals(parts)) {
    if (hasRunnableScriptDecision(parts)) return 'continue'
    await _recordStep(ctx, { streamId, generation, interruptible: false })
    await park(ctx, stream, 'awaiting_approval')
    await scheduleSleepWake(ctx, stream, wakeAt)
    if (execPending) {
      await scheduleProbe(ctx, { streamId, generation })
    }
    return 'suspended'
  }

  if (
    wakeAt !== undefined && !approvedCallPending
    && (!execPending || execBlocked)
  ) {
    await parkSleep(ctx, stream, wakeAt)
    if (execPending) await scheduleProbe(ctx, { streamId, generation })
    return 'suspended'
  }

  return 'continue'
}

/** Parks a turn and routes sub-agent approval notifications to the parent. */
async function park(
  ctx: MutationCtx,
  stream: Doc<'streams'>,
  status: 'awaiting_input' | 'awaiting_approval',
) {
  if (!stream.state.processingMessageId) {
    error('Cannot park an unclaimed stream', 409)
  }

  await ctx.db.patch(stream._id, {
    state: {
      phase: status,
      processingMessageId: stream.state.processingMessageId,
      processingContentId: stream.state.processingContentId,
    },
    attempt: 0,
    leaseExpiresAt: Date.now() + APPROVAL_LEASE_MS,
  })

  const session = await getSessionWithWorkspace(ctx, stream.sessionId)
  const sessionId = session?.parent?.sessionId ?? stream.sessionId
  // A grant can commit between the approval gate and this stream parking.
  const { paths } = await getApprovals(ctx, sessionId)
  if (paths?.length) await queuePathRecheck(ctx, stream, paths)
  if (status === 'awaiting_approval') {
    await notifyToolApprovals(ctx, stream, sessionId)
    return
  }

  await notifyQuestions(ctx, stream, sessionId)
}

export type ChildOutcome =
  | { kind: 'complete' }
  | { kind: 'stopped' }
  | { kind: 'failed'; message: string }

/**
 * Delivers a finished child's report to the parent session as its own
 * `subagent-report` message, then wakes the parent with a fresh invoke turn
 * when it is idle.
 */
export async function deliverChildReport(
  ctx: MutationCtx,
  childStream: Doc<'streams'>,
  outcome: ChildOutcome,
) {
  if (childStream.suppressReport) return

  const childSession = await ctx.db.get(childStream.sessionId)
  const parent = childSession?.parent
  if (!childSession || !parent) return

  const parentSession = await ctx.db.get(parent.sessionId)
  if (!parentSession) return

  const agent = await ctx.db.get(childStream.agentId)

  if (childSession.documentTargets) {
    const authorized = await canDelegate(ctx, childStream, parentSession,
      childSession.documentTargets).catch(() => false)
    if (!authorized) {
      outcome = { kind: 'failed', message: 'Document access changed. Report withheld.' }
    }
  }
  const part: SubagentReportPart = {
    type: 'subagent-report',
    sessionId: childSession._id,
    agentName: childSession.documentTargets
      ? 'Document assistant'
      : agent?.name ?? 'Sub-agent',
    ...(childSession.title ? { title: childSession.title } : {}),
    ...(await resolveReport(ctx, childStream, outcome)),
  }

  // Insert message without calling syncActivity as it's synced upon wake
  // turn completion anyway
  const { messageId } = await insertMessage(
    ctx,
    {
      sessionId: parent.sessionId,
      sender: { type: 'agent', id: childStream.agentId },
      role: 'user',
      status: 'done',
    },
    [part],
  )

  // A live parent turn consumes the report at its end via the follow-up gate
  if (await getActiveStream(ctx, parent.sessionId)) return

  const message = await ctx.db.get(messageId)
  if (!message) return

  await reserveInvokeTurn(ctx, {
    sessionId: parentSession._id,
    boundaryMessage: message,
    invokedBy: childStream.invokedBy,
  })
}

async function resolveReport(
  ctx: MutationCtx,
  childStream: Doc<'streams'>,
  outcome: ChildOutcome,
): Promise<{ status: SubagentReportStatus; text: string }> {
  if (outcome.kind === 'failed') {
    return { status: 'failed', text: `Sub-agent failed: ${outcome.message}` }
  }

  const command = childStream.command
  const interruptedSummary = command.kind === 'compact'
    && command.thresholdResume
  const report = interruptedSummary
    ? ''
    : truncateReport(await childReportText(ctx, childStream))

  if (outcome.kind === 'stopped') {
    const note = '[The sub-agent was stopped before finishing.]'
    return { status: 'stopped', text: report ? `${report}\n\n${note}` : note }
  }

  return {
    status: 'complete',
    text: report || '(The sub-agent finished without a report.)',
  }
}

/** The sub-agent's report, extracted by concatenating the final text parts. */
async function childReportText(
  ctx: MutationCtx,
  childStream: Doc<'streams'>,
): Promise<string> {
  if (!childStream.state.processingMessageId) return ''
  const message = await ctx.db.get(childStream.state.processingMessageId)
  if (!message) return ''

  const { parts } = await withModelParts(ctx, message)

  let start = parts.length
  while (start > 0 && isTextPart(parts[start - 1])) start--

  return parts
    .slice(start)
    .flatMap((part) => (isTextPart(part) ? [part.text] : []))
    .join('\n\n')
    .trim()
}

function isTextPart(part: unknown): part is { type: 'text'; text: string } {
  const typed = part as { type?: string; text?: unknown }
  return typed.type === 'text' && typeof typed.text === 'string'
}

function truncateReport(text: string): string {
  if (text.length <= REPORT_MAX_CHARS) return text
  return (
    text.slice(0, REPORT_MAX_CHARS)
    + '\n\n[Report truncated. The full transcript is in the sub-agent session.]'
  )
}

/**
 * Reschedules the turn once every approval in the step is settled,
 * otherwise just refreshes the lease.
 */
export async function resumeIfSettled(
  ctx: MutationCtx,
  stream: Doc<'streams'>,
  parts: unknown[],
) {
  if (
    hasRunnableScriptDecision(parts)
    && (stream.state.phase === 'awaiting_input'
      || stream.state.phase === 'awaiting_approval')
  ) {
    await scheduleStream(ctx, stream._id, { resetAttempt: true })
    return
  }
  if (hasPendingQuestions(parts)) {
    if (stream.state.phase === 'awaiting_input') {
      await refreshUserResponseLease(ctx, stream)
    } else {
      await park(ctx, stream, 'awaiting_input')
    }
    return
  }

  if (hasPendingToolApprovals(parts)) {
    if (stream.state.phase === 'awaiting_approval') {
      await refreshUserResponseLease(ctx, stream)
    } else {
      await park(ctx, stream, 'awaiting_approval')
    }
    return
  }

  await scheduleStream(ctx, stream._id, { resetAttempt: true })
}

async function refreshUserResponseLease(
  ctx: MutationCtx,
  stream: Doc<'streams'>,
) {
  await ctx.db.patch(stream._id, {
    attempt: 0,
    leaseExpiresAt: Date.now() + APPROVAL_LEASE_MS,
  })
}
