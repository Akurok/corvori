import * as ToolNames from '@cv/core/tool-names'

import type { Doc, Id } from '../../_generated/dataModel'
import type { MutationCtx } from '../../_generated/server'
import { pendingTaskParts, taskInput, type TaskToolInput, type TaskToolPart } from '../../lib/subagent'
import type { StreamExecutionArgs } from '../../validators/streams'
import { resolveSpawnableAgents } from '../agent/subagents'
import { canDelegate } from '../documents/tools'
import { getProcessingSegmentRow, insertMessage, patchSegmentParts } from '../messageContents'
import { syncActivity } from '../messages'
import { createPlanLinkPart, getBySession as getPlan } from '../plans'
import { getSessionWithWorkspace } from '../session/folderContext'
import { grantMembership } from '../session/memberships'
import { reserveTaskDirectory } from '../session/sessionFiles'
import type { Session } from '../session/types'
import { assertAgentAvailable } from '../skills/access'
import { childSessions } from '../subagent/children'
import { resolveSubagentModel, type SubagentModelSettings } from '../subagent/models'
import { sessionToolNames } from '../tool/selection'
import { ownsExecution, scheduleStream } from './execution'
import { STREAM_LEASE_MS } from './lease'
import { sendTaskMessage } from './subagentMessages'

/** Starts one nested delegation and persists its acknowledgment before returning. */
export async function startScriptTask(
  ctx: MutationCtx,
  { toolCallId, ...execution }: StreamExecutionArgs & { toolCallId: string },
) {
  const stream = await ctx.db.get(execution.streamId)
  if (!ownsExecution(stream, execution)) return null

  const row = await getProcessingSegmentRow(ctx, stream)
  const session = await getSessionWithWorkspace(ctx, stream.sessionId)
  if (!row || !session || session.parent) return null

  const existing = row.parts.find(part => part?.toolCallId === toolCallId)
  if (!existing?.scriptId || !existing.scriptTaskPending) return null
  if (existing.state !== 'input-available') return existing

  const part = pendingTaskParts([existing])[0]
  if (!part || !stream.state.processingMessageId) return null

  const parts = await dispatchTasks(ctx, stream, session, row.parts, [part])
  await patchSegmentParts(ctx, stream.state.processingMessageId, row, parts)

  return parts.find(item => (item as { toolCallId?: string })?.toolCallId === toolCallId)
}

export type TaskContext = {
  stream: Doc<'streams'>
  session: Session
  parent: Doc<'agents'>
  spawnable: Awaited<ReturnType<typeof resolveSpawnableAgents>>
  children: Map<string, Id<'sessions'>>
}

/** Resolve access and sibling titles once, then settle calls in transcript order. */
export async function dispatchTasks(
  ctx: MutationCtx,
  stream: Doc<'streams'>,
  session: Session,
  parts: unknown[],
  pending: TaskToolPart[],
) {
  const context = await taskContext(ctx, stream, session)
  const settled = new Map<unknown, TaskToolPart>()
  for (const part of pending) {
    const result = context
      ? await dispatchTask(ctx, context, part)
      : { errorText: 'Delegation is no longer enabled.' }
    const state = 'errorText' in result ? 'output-error' : 'output-available'
    settled.set(part, { ...part, ...result, state })
  }
  return parts.map(part => settled.get(part) ?? part)
}

async function taskContext(
  ctx: MutationCtx,
  stream: Doc<'streams'>,
  session: Session,
): Promise<TaskContext | null> {
  if (session.parent || session.settings?.disabled || session.contextLock) return null
  const parent = await ctx.db.get(stream.agentId)
  if (!parent) return null
  const tools = await sessionToolNames(ctx, session._id, parent, stream.invokedBy)
  if (!tools.includes(ToolNames.TASK_TOOL_NAME)) return null

  const spawnable = await resolveSpawnableAgents(ctx, parent)
  const children = new Map<string, Id<'sessions'>>()
  for (const child of await childSessions(ctx, session._id)) {
    if (child.title) children.set(child.title.trim(), child._id)
  }
  return { stream, session, parent, spawnable, children }
}

async function dispatchTask(
  ctx: MutationCtx,
  context: TaskContext,
  part: TaskToolPart,
) {
  if (part.type === ToolNames.SEND_MESSAGE_TOOL_PART_TYPE) {
    return sendTaskMessage(ctx, context, part.input)
  }

  const { stream, session, spawnable, children, parent } = context
  const input = taskInput(part)
  if (!input) {
    return { errorText: 'Invalid task input: agent_name, title and prompt are required.' }
  }
  const target = spawnable.find(candidate => candidate.name === input.agent_name)
  const targets = input.documentIds
  if (targets && !await canDelegate(ctx, stream, session, targets)) {
    return { errorText: 'Document delegation unavailable.' }
  }
  const agent = targets ? parent : target && await ctx.db.get(target._id)
  if (!agent) {
    const roster = spawnable.map(candidate => candidate.name).join(', ')
    return {
      errorText: `Unknown agent "${input.agent_name}". Available agents: ${
        roster || 'none'
      }.`,
    }
  }

  const resolved = await resolveSubagentModel(ctx, { parent, session, agent })
  if (resolved.error !== undefined) return { errorText: resolved.error }

  const title = availableTitle(children, input.title)
  const subagentSessionId = await spawnChild(ctx, {
    settings: resolved.settings,
    stream,
    session,
    agent,
    input: { ...input, title },
    toolCallId: part.toolCallId,
  })
  children.set(title, subagentSessionId)

  return {
    subagentSessionId,
    subagentTitle: title,
    output: `Task ${JSON.stringify(title)} started in the background. `
      + 'Use this exact name with send_message. Its report will arrive later. '
      + 'To wait for it, end your turn.',
  }
}

function availableTitle(children: TaskContext['children'], requested: string) {
  let title = requested
  for (let number = 2; children.has(title); number++) {
    title = `${requested} (${number})`
  }
  return title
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
  const { title } = input

  // A child session inherits the parent's mode
  const mode = session.mode === 'plan' ? 'plan' : undefined

  const childSessionId = await ctx.db.insert('sessions', {
    ownerId: session.ownerId,
    ...(input.documentIds
      && { documentTargets: input.documentIds, documentCapture: input.capture }),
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

  await grantMembership(ctx, {
    sessionId: childSessionId,
    userId: session.ownerId,
    role: 'owner',
    lastMessageAt: now,
    title,
    hidden: true,
  }, input.documentIds)

  await ctx.db.insert('sessionAgents', {
    sessionId: childSessionId,
    agentId: agent._id,
    addedBy: session.ownerId,
  })

  // Carry over the parent's plan (resolved to a <plan> block)
  const plan = input.documentIds ? null : await getPlan(ctx, session._id)
  const parts = [
    ...(plan?.content.trim() ? [createPlanLinkPart(plan)] : []),
    {
      type: 'text',
      text: input.documentIds
        ? 'Use get_document_outline and read_document before editing. Target document IDs: '
          + input.documentIds.join(', ')
          + '. Report the status and include any document and undo links returned by tools. If ambiguous, report the choices.\n'
          + input.prompt
        : input.prompt,
    },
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
    reportToParent: true,
  })

  await scheduleStream(ctx, childStreamId)

  return childSessionId
}
