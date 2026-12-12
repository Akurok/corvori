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
import { reserveTaskDirectory } from '../session/sessionFiles'
import type { Session } from '../session/types'
import { assertAgentAvailable } from '../skills/access'
import { resolveSubagentModel, type SubagentModelSettings } from '../subagent/models'
import { sessionToolNames } from '../tool/selection'
import { ownsExecution, scheduleStream } from './execution'
import { STREAM_LEASE_MS } from './lease'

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

  const agent = await ctx.db.get(stream.agentId)
  const tools = agent
    ? await sessionToolNames(ctx, session._id, agent, stream.invokedBy)
    : []
  const spawnable = agent && tools.includes(ToolNames.TASK_TOOL_NAME)
    ? await resolveSpawnableAgents(ctx, agent)
    : []
  const parts = await spawnChildForTask(ctx, {
    stream,
    session,
    spawnable,
    parts: row.parts,
    part,
  })
  await patchSegmentParts(ctx, stream.state.processingMessageId, row, parts)

  return parts.find(item => (item as { toolCallId?: string })?.toolCallId === toolCallId)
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
export async function spawnChildForTask(
  ctx: MutationCtx,
  { stream, session, spawnable, parts, part }: SpawnTaskArgs,
): Promise<unknown[]> {
  const input = taskInput(part)
  const target = input
    ? spawnable.find((candidate) => candidate.name === input.agent_name)
    : undefined
  const delegated = input?.agent_name === 'document' && input.documentIds
  const allowed = delegated && await canDelegate(ctx, stream, session, delegated)
  const agent = delegated
    ? (allowed ? await ctx.db.get(stream.agentId) : null)
    : target
    ? await ctx.db.get(target._id)
    : null
  if (input && !delegated) delete input.documentIds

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
    output: `Sub-agent "${agent.name}" started in the background `
      + `(session ${childSessionId}). Its report will arrive as a later `
      + 'message in this conversation. To wait for it, end your turn.',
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
    suppressFollowUp: true,
  })

  await scheduleStream(ctx, childStreamId)

  return childSessionId
}
