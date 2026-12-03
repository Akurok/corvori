import { ASK_TOOL_NAME, TASK_TOOL_NAME } from '@cv/core/const'
import { hasPendingQuestions, isPendingAskPart } from '@cv/core/utils/ask'
import { hasPendingToolApprovals } from '@cv/core/utils/tool-parts'
import { hasPendingYield } from '@cv/core/utils/yield'
import { hasRunnableProgramDecision, pendingProgram } from '@cv/core/workspace/program'
import { scheduleProbe } from '../workspaceProgram/lifecycle'

import type { Doc, Id } from '../../_generated/dataModel'
import type { MutationCtx } from '../../_generated/server'
import { error } from '../../errors'
import {
  type SubagentReportPart,
  type SubagentReportStatus,
  type TaskToolInput,
  type TaskToolPart,
  pendingTaskParts,
  taskInput,
} from '../../lib/subagent'
import type { StreamExecutionArgs } from '../../validators/streams'
import { resolveSpawnableAgents } from '../agent/subagents'
import { queuePathRecheck } from '../chat/pendingPathApprovals'
import {
  getProcessingSegmentRow,
  insertMessage,
  patchSegmentParts,
} from '../messageContents'
import { syncActivity } from '../messages'
import { notifyQuestions, notifyToolApprovals } from '../notifications/records'
import { createPlanLinkPart, getBySession as getPlan } from '../plans'
import { withModelParts } from '../promptEvaluation/messageParts'
import { getSessionWithWorkspace } from '../session/folderContext'
import { getActiveStream } from '../session/memberships'
import { reserveTaskDirectory } from '../session/sessionFiles'
import { getApprovals } from '../session/state'
import type { Session } from '../session/types'
import { assertAgentAvailable } from '../skills/access'
import {
  type SubagentModelSettings,
  resolveSubagentModel,
} from '../subagent/models'
import { sessionToolNames } from '../tool/selection'
import { ownsExecution } from './execution'
import { scheduleStream } from './execution'
import {
  APPROVAL_LEASE_MS,
  STREAM_LEASE_MS,
  reserveInvokeTurn,
} from './lifecycle'
import { _recordStep } from './lifecycleProgress'
import { honorSoftStop } from './stop'
import { requestYield } from './yieldRequest'

/** Reports stay under the segment split budget. The full transcript lives in the child session. */
const REPORT_MAX_CHARS = 32 * 1024

export type SuspendStepResult = 'suspended' | 'continue' | 'abort'

/**
 * Handles a step that ended with pending questions, approvals, and/or tasks.
 *
 * Parent sessions: spawns a background child session for a valid task call
 * and settles the part right away with a started acknowledgment that the
 * model sees (invalid ones settle as errors). The child reports back later
 * via deliverChildReport. The stream only suspends when approvals are also
 * pending.
 *
 * Sub-agent approvals park the child while the parent session collects responses.
 */
export async function _suspendStep(
  ctx: MutationCtx,
  { streamId, generation }: StreamExecutionArgs,
): Promise<SuspendStepResult> {
  const stream = await ctx.db.get(streamId)
  if (!ownsExecution(stream, { streamId, generation })) return 'abort'
  if (await honorSoftStop(ctx, stream)) return 'abort'

  const session = await getSessionWithWorkspace(ctx, stream.sessionId)
  const row = await getProcessingSegmentRow(ctx, stream)
  if (!session || !row) return 'abort'

  let parts = row.parts
  const pending = pendingTaskParts(parts)
  if (!session.parent && pending.length > 0) {
    const agent = await ctx.db.get(stream.agentId)
    const tools = agent
      ? await sessionToolNames(ctx, session._id, agent, stream.invokedBy)
      : []
    const spawnable =
      agent && tools.includes(TASK_TOOL_NAME)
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
    if (!names.includes(ASK_TOOL_NAME)) {
      parts = parts.map((part) =>
        isPendingAskPart(part)
          ? {
              ...part,
              state: 'output-error',
              errorText: 'Ask questions is no longer enabled.',
            }
          : part,
      )
      await patchSegmentParts(ctx, stream.state.processingMessageId, row, parts)
    }
  }

  if (!session.parent && hasPendingYield(parts)) {
    const outcome = await requestYield(ctx, { stream, session, row, parts })
    if (outcome.parked) return 'suspended'
    parts = outcome.parts
  }

  if (!session.parent && hasPendingQuestions(parts)) {
    await _recordStep(ctx, { streamId, generation, interruptible: false })
    await park(ctx, stream, 'awaiting_input')
    return 'suspended'
  }

  if (hasPendingToolApprovals(parts)) {
    if (hasRunnableProgramDecision(parts)) return 'continue'
    await _recordStep(ctx, { streamId, generation, interruptible: false })
    await park(ctx, stream, 'awaiting_approval')
    if (parts.some(pendingProgram)) {
      await scheduleProbe(ctx, { streamId, generation })
    }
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
  if (!stream.state.processingMessageId)
    error('Cannot park an unclaimed stream', 409)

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

type SpawnTaskArgs = {
  stream: Doc<'streams'>
  session: Session
  spawnable: { _id: Id<'agents'>; name: string }[]
  parts: unknown[]
  part: TaskToolPart
}

/**
 * Spawns the background child for one task call and settles the part with a
 * started acknowledgment, or settles it as an error.
 */
async function spawnChildForTask(
  ctx: MutationCtx,
  { stream, session, spawnable, parts, part }: SpawnTaskArgs,
): Promise<unknown[]> {
  const input = taskInput(part)
  const target = input
    ? spawnable.find((candidate) => candidate.name === input.agent_name)
    : undefined
  const agent = target ? await ctx.db.get(target._id) : null

  if (!input || !agent) {
    const roster = spawnable.map((candidate) => candidate.name).join(', ')
    return replacePart(parts, part, {
      ...part,
      state: 'output-error',
      errorText: input
        ? `Unknown agent "${input.agent_name}". Available agents: ${roster || 'none'}.`
        : 'Invalid task input: agent_name and prompt are required.',
    })
  }

  const parent = await ctx.db.get(stream.agentId)
  const resolved = await resolveSubagentModel(ctx, { parent, session, agent })
  if (resolved.error !== undefined) {
    return replacePart(parts, part, {
      ...part,
      state: 'output-error',
      errorText: resolved.error,
    })
  }

  const childSessionId = await spawnChild(ctx, {
    settings: resolved.settings,
    stream,
    session,
    agent,
    input,
    toolCallId: part.toolCallId,
  })

  return replacePart(parts, part, {
    ...part,
    state: 'output-available',
    subagentSessionId: childSessionId,
    output:
      `Sub-agent "${agent.name}" started in the background ` +
      `(session ${childSessionId}). Its report will arrive as a later ` +
      'message in this conversation. To wait for it, end your turn.',
  })
}

function replacePart(
  parts: unknown[],
  part: TaskToolPart,
  next: unknown,
): unknown[] {
  return parts.map((entry) => (entry === part ? next : entry))
}

type SpawnChildArgs = {
  settings: SubagentModelSettings
  stream: Doc<'streams'>
  session: Session
  agent: Doc<'agents'>
  input: TaskToolInput
  toolCallId: string
}

/**
 * Creates the hidden child session (owned by the parent's owner, sharing its
 * workspace, approvals and mode), posts the task prompt as a user role turn
 * from the parent agent, and schedules the child's stream.
 */
async function spawnChild(
  ctx: MutationCtx,
  { stream, session, agent, input, toolCallId, settings }: SpawnChildArgs,
): Promise<Id<'sessions'>> {
  const now = Date.now()
  // A preset title keeps scheduleTitle from running for hidden sessions
  const title = input.title ?? input.prompt.trim().slice(0, 80)

  // A child session inherits the parent's mode
  const command = stream.command
  const supportsPlanMode = command.kind === 'invoke' || command.kind === 'retry'
  const mode = supportsPlanMode ? command.mode : undefined

  const childSessionId = await ctx.db.insert('sessions', {
    ownerId: session.ownerId,
    title,
    activeAgentId: agent._id,
    ...settings,
    mode,
    parent: {
      sessionId: session._id,
      streamId: stream._id,
      toolCallId,
      agentId: stream.agentId,
    },
    lastMessageAt: now,
  })

  const taskDirectory = await reserveTaskDirectory(ctx, session._id)
  await ctx.db.patch(childSessionId, { taskDirectory })

  await ctx.db.insert('userSessions', {
    sessionId: childSessionId,
    userId: session.ownerId,
    role: 'owner',
    lastMessageAt: now,
    title,
    hidden: true,
  })

  await ctx.db.insert('sessionAgents', {
    sessionId: childSessionId,
    agentId: agent._id,
    addedBy: session.ownerId,
  })

  // Carry over the parent's plan (resolved to a <plan> block)
  const plan = await getPlan(ctx, session._id)
  const parts = [
    ...(plan?.content.trim() ? [createPlanLinkPart(plan)] : []),
    { type: 'text', text: input.prompt },
  ]

  const { messageId } = await insertMessage(
    ctx,
    {
      sessionId: childSessionId,
      sender: { type: 'agent', id: stream.agentId },
      role: 'user',
      status: 'done',
    },
    parts,
  )
  await syncActivity(ctx, childSessionId, parts)

  const prompt = await ctx.db.get(messageId)
  await assertAgentAvailable(ctx, agent._id)
  const childStreamId = await ctx.db.insert('streams', {
    generation: 0,
    changeGroupId: stream.changeGroupId ?? String(stream._id),
    sessionId: childSessionId,
    agentId: agent._id,
    // The parent's invoker gates workspace tools in the child too
    invokedBy: stream.invokedBy,
    contextBoundaryMessageId: messageId,
    contextBoundaryCreationTime: prompt?._creationTime,
    command: { kind: 'invoke', mode },
    state: { phase: 'reserved' },
    attempt: 0,
    leaseExpiresAt: now + STREAM_LEASE_MS,
    suppressFollowUp: true,
  })

  await scheduleStream(ctx, childStreamId)

  return childSessionId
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

  const part: SubagentReportPart = {
    type: 'subagent-report',
    sessionId: childSession._id,
    agentName: agent?.name ?? 'Sub-agent',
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
  const interruptedSummary =
    command.kind === 'compact' && command.thresholdResume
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
    text.slice(0, REPORT_MAX_CHARS) +
    '\n\n[Report truncated. The full transcript is in the sub-agent session.]'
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
  if (hasPendingQuestions(parts)) {
    if (stream.state.phase === 'awaiting_input') {
      await refreshUserResponseLease(ctx, stream)
    } else {
      await park(ctx, stream, 'awaiting_input')
    }
    return
  }

  if (hasPendingToolApprovals(parts)) {
    if (
      hasRunnableProgramDecision(parts)
      && stream.state.phase === 'awaiting_approval'
    ) {
      await scheduleStream(ctx, stream._id, { resetAttempt: true })
      return
    }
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
