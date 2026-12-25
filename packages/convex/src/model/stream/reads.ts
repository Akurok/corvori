import { sha256 } from '@cv/core/sha256'
import { SIDEBAR_STREAM_BATCH_SIZE } from '@cv/core/sidebar-streams'
import * as ToolNames from '@cv/core/tool-names'
import { activeDocument } from '../documents/agentContext'

import type { Doc, Id } from '../../_generated/dataModel'
import type { QueryCtx } from '../../_generated/server'
import { error } from '../../errors'
import type { AuthQueryCtx } from '../../functions'
import { minRole } from '../../lib/roles'
import { sharedSessionId } from '../../lib/subagent'
import type { StreamExecutionArgs } from '../../validators/streams'
import { resolveSpawnableAgents } from '../agent/subagents'
import { activeAttachmentMessages, hasLoadedAttachmentMedia, isAttachmentImage } from '../attachments/media'
import { forStream as changeSetForStream } from '../changes/sets'
import { hasInvocationAccess } from '../mcp/runtime'
import { resolve as resolveMcpServers } from '../mcp/servers'
import { memoryState } from '../memory/vectors'
import { getProcessingSegmentRow, withParts } from '../messageContents'
import { textFromParts } from '../messages'
import { getBySession as getPlan } from '../plans'
import { withModelParts } from '../promptEvaluation/messageParts'
import { listItems as listPromptEvaluationItems } from '../promptEvaluation/records'
import { evaluateHistoryStatus, readHistoryEvaluationInputs } from '../promptEvaluation/state'
import { resolveSets as resolvePromptSets } from '../prompts'
import { getSavedModel } from '../provider/providers'
import { getBySessionAgent as getSessionCache } from '../session/cache'
import { getSessionWithWorkspace } from '../session/folderContext'
import { countParticipants, getAccess } from '../session/memberships'
import { getApprovals, getState, resolveApprovals } from '../session/state'
import { getByOwnerId as getSettings } from '../settings'
import { hasPendingShellWait } from '../shell/waits'
import { agentWithHome } from '../skills/homes'
import { hasStoredMcpOutput } from '../tool/availabilityRead'
import { availableToolkits } from '../toolkits/access'
import { toolkitSkillFingerprint } from '../toolkits/skillContext'
import { latestContextFingerprints } from './contextNotes'
import { ownsExecution } from './execution'
import { replaysProcessingMessage, resolveHistoryBoundary } from './historyBoundary'
import { listDoneHistory } from './providerHistory'
import { hasOutputRef, isFileImagePart } from './toolOutput'
import type { RunningStream } from './types'

export { _getProviderHistory } from './providerHistory'

export async function activeSessionIdsForSessions(
  ctx: AuthQueryCtx,
  { sessionIds }: { sessionIds: Id<'sessions'>[] },
) {
  if (sessionIds.length > SIDEBAR_STREAM_BATCH_SIZE) {
    error('Too many sessions in a streaming status request', 400)
  }

  return findStreamingSessions([...new Set(sessionIds)], async (id) => {
    const access = await getAccess(ctx, id, ctx.userId)
    return access ? hasSessionStream(ctx, id) : false
  })
}

async function findStreamingSessions(
  ids: Id<'sessions'>[],
  hasStream: (id: Id<'sessions'>) => Promise<boolean>,
) {
  const streaming = await Promise.all(ids.map(hasStream))
  return ids.filter((_, index) => streaming[index])
}

async function hasSessionStream(ctx: QueryCtx, sessionId: Id<'sessions'>) {
  const stream = await ctx.db
    .query('streams')
    .withIndex('by_sessionId', (q) => q.eq('sessionId', sessionId))
    .first()
  return stream !== null
}

export async function _getContext(
  ctx: QueryCtx,
  execution: StreamExecutionArgs,
) {
  const stream = await ctx.db.get(execution.streamId)
  if (!ownsExecution(stream, execution)) return null
  return loadStreamContext(ctx, stream)
}

/** Runs all pre-step readiness checks and returns stream context when ready. */
export async function _getStepPreflight(
  ctx: QueryCtx,
  execution: StreamExecutionArgs,
) {
  const stream = await ctx.db.get(execution.streamId)
  if (!ownsExecution(stream, execution)) return { status: 'stopped' as const }
  if (stream.stopAt) return { status: 'stop_requested' as const }

  const [pendingMcp, outputRow, boundary, evalInputs] = await Promise.all([
    ctx.db
      .query('mcpOperations')
      .withIndex('by_streamId_delivered',
        (q) => q.eq('streamId', execution.streamId).eq('delivered', false))
      .take(1),
    getProcessingSegmentRow(ctx, stream),
    resolveHistoryBoundary(ctx, stream),
    readHistoryEvaluationInputs(ctx, stream, null),
  ])

  const hasPendingMcp = pendingMcp.length > 0
  const hasPendingShellWaits = hasPendingShellWait(outputRow)
  if (hasPendingMcp || hasPendingShellWaits) {
    return { status: 'waits' as const, hasPendingMcp, hasPendingShellWaits }
  }

  const history = await evaluateHistoryStatus(ctx, stream, boundary, {
    ...evalInputs,
    processingRow: replaysProcessingMessage(stream.command) ? outputRow : null,
  })
  if (history.error || history.waiting || history.needsLiveEvaluation) {
    return { status: 'pending_history' as const, history }
  }

  const context = await loadStreamContext(ctx, stream, outputRow, boundary)
  if (!context) return { status: 'stopped' as const }
  return { status: 'ready' as const, context }
}

type HistoryBoundary = Awaited<ReturnType<typeof resolveHistoryBoundary>>

/** Loads stream step context in parallel, reusing an already-fetched output row. */
async function loadStreamContext(
  ctx: QueryCtx,
  stream: RunningStream,
  preloadedOutputRow?: Doc<'messageContents'> | null,
  preloadedBoundary?: HistoryBoundary,
) {
  const [session, agent, invoker, output] = await Promise.all([
    getSessionWithWorkspace(ctx, stream.sessionId),
    agentWithHome(ctx, stream.agentId),
    ctx.db.get(stream.invokedBy),
    ctx.db.get(stream.state.processingMessageId),
  ])
  if (!session || !agent || !invoker || !output) return null

  const sameOwner = invoker._id === agent.ownerId
  // Sub-agent sessions never spawn further sub-agents (flat only)
  const canSpawn = agent.tools?.includes(ToolNames.TASK_TOOL_NAME) && !session.parent
  const checksMcpOutput = Boolean(agent.tools?.includes('mcp_access'))
  const isReply = stream.command.kind === 'invoke' || stream.command.kind === 'retry'

  const [
    owner,
    outputRow,
    settings,
    separateInvokerSettings,
    participants,
    plan,
    prompts,
    mcpServers,
    overrideModel,
    spawnableAgents,
    sessionCache,
    state,
    toolkits,
    memory,
    parentApprovals,
    storedMcpOutput,
    changeSet,
    document,
  ] = await Promise.all([
    ctx.db.get(agent.ownerId),
    preloadedOutputRow !== undefined
      ? preloadedOutputRow
      : getProcessingSegmentRow(ctx, stream),
    getSettings(ctx, agent.ownerId),
    sameOwner ? null : getSettings(ctx, invoker._id),
    countParticipants(ctx, stream.sessionId),
    // Sub-agents can read the parent's draft
    getPlan(ctx, sharedSessionId(session)),
    resolvePromptSets(ctx, agent),
    resolveMcpServers(ctx, agent.ownerId, {
      withCredentials: true,
      agentId: agent._id,
      sessionId: stream.sessionId,
    }),
    agent.modelOverride
      ? getSavedModel(ctx, agent.ownerId, agent.modelOverride.modelId)
      : undefined,
    canSpawn ? resolveSpawnableAgents(ctx, agent) : [],
    getSessionCache(
      ctx,
      stream.sessionId,
      stream.agentId,
      minRole(invoker.role, 'admin'),
    ),
    getState(ctx, stream.sessionId),
    availableToolkits(ctx, agent._id, stream.sessionId),
    memoryState(ctx, agent),
    session.parent ? getApprovals(ctx, stream.sessionId) : null,
    checksMcpOutput ? hasStoredMcpOutput(ctx, session._id, agent) : false,
    changeSetForStream(ctx, stream._id),
    activeDocument(ctx, session, stream),
  ])
  if (!owner) return null

  const contextId = isReply ? sessionCache?.tools?.contextId : undefined
  const wantsRecallQuery = isReply
    && memory.ready
    && Boolean(agent.memoriesEnabled)
    && Boolean(memory.searchIndex)
    && !output.metadata?.recalledMemories
  const boundary = (contextId || wantsRecallQuery)
    ? (preloadedBoundary ?? (await resolveHistoryBoundary(ctx, stream)))
    : undefined

  const [
    toolkitContext,
    toolkitSkillRevision,
    promptEvaluationItems,
    hasToolkitAccess,
    contextNoteFingerprints,
    recallQuery,
  ] = await Promise.all([
    buildToolkitContext(toolkits),
    toolkitSkillFingerprint(toolkits),
    sessionCache?.promptEvaluationId
      ? readPromptEvaluationItems(ctx, sessionCache.promptEvaluationId)
      : undefined,
    toolkits.length > 0 && minRole(invoker.role, 'admin')
      ? hasInvocationAccess(ctx, stream.sessionId, invoker._id)
      : false,
    contextId
      ? latestContextFingerprints(ctx, stream, contextId, boundary)
      : undefined,
    wantsRecallQuery && boundary
      ? readLatestRecallQuery(ctx, stream.sessionId, boundary)
      : undefined,
  ])

  return {
    sessionCache,
    promptEvaluationItems,
    contextNoteFingerprints,
    hasChangeSet: Boolean(changeSet),
    changeSetPhase: changeSet?.phase,
    changeSetMessageId: changeSet?.messageId,
    activeDocument: document,
    memoryReady: memory.ready,
    memorySearchIndex: memory.searchIndex,
    recallQuery,
    manualCompactionQueued: state?.commandQueue?.some(({ name }) => name === 'compact')
      ?? false,
    environment: state?.environment ?? {},
    toolApprovals: session.parent
      ? parentApprovals!
      : resolveApprovals(state, session.workspace),
    spawnableAgents,
    stream,
    session,
    agent,
    invoker,
    invokerSettings: sameOwner ? settings : separateInvokerSettings,
    owner,
    ownerSettings: settings,
    output: { ...output, parts: outputRow?.parts ?? [] },
    settings,
    prompts,
    toolkits,
    hasToolkitAccess,
    toolkitContext,
    toolkitSkillRevision,
    toolkitCount: toolkits.length,
    hasStoredMcpOutput: storedMcpOutput,
    mcpServers,
    overrideModel: agent.modelOverride
      ? {
        label: overrideModel?.model.label,
        available: Boolean(overrideModel && overrideModel.model.available !== false),
      }
      : undefined,
    plan,
    ...participants,
  }
}

async function readLatestRecallQuery(
  ctx: QueryCtx,
  sessionId: Id<'sessions'>,
  { floor, upper }: HistoryBoundary,
) {
  if (floor >= upper) return undefined
  const messages = ctx.db
    .query('messages')
    .withIndex('by_sessionId_status_contextEligible', (q) =>
      q
        .eq('sessionId', sessionId)
        .eq('status', 'done')
        .eq('contextEligible', true)
        .gt('_creationTime', floor)
        .lte('_creationTime', upper))
    .order('desc')

  for await (const row of messages) {
    if (row.role !== 'user' || row.type || row.hidden) continue
    const joined = await withModelParts(ctx, row)
    const text = textFromParts(joined.parts).trim()
    return text || undefined
  }
  return undefined
}

async function readPromptEvaluationItems(
  ctx: QueryCtx,
  evaluationId: Id<'promptEvaluations'>,
) {
  return (await listPromptEvaluationItems(ctx, evaluationId)).map(
    ({ item }) => item,
  )
}

function buildToolkitContext(toolkits: Doc<'toolkits'>[]) {
  return Promise.all(
    toolkits.map(async (row) => ({
      id: row._id,
      name: row.name,
      fingerprint: await sha256(
        JSON.stringify([row.revision, row.skillsEnabled, row.disabledSkills]),
      ),
    })),
  )
}

export async function _isActive(
  ctx: QueryCtx,
  { streamId, generation }: StreamExecutionArgs,
) {
  const stream = await ctx.db.get(streamId)
  return ownsExecution(stream, { streamId, generation })
}

/** Detects media loaded anywhere in the active debounced turn or tool step. */
async function getActiveMediaState(ctx: QueryCtx, stream: Doc<'streams'>) {
  const processing = stream.state.processingMessageId
    ? await ctx.db.get(stream.state.processingMessageId)
    : null
  if (processing) {
    const joined = await withParts(ctx, processing)
    if (hasLoadedAttachmentMedia(joined.parts)) return true
    if (
      joined.parts.some((part) => isFileImagePart(part) && hasOutputRef(part))
    ) {
      return true
    }
  }

  if (!stream.contextBoundaryMessageId) return false

  const { upper, floor, summary } = await resolveHistoryBoundary(ctx, stream)
  const history = await listDoneHistory(ctx, stream.sessionId, floor, upper)

  const activeIds = activeAttachmentMessages(
    history.filter((message) => message._id !== summary?._id),
    stream.contextBoundaryMessageId,
  )
  if (activeIds.size === 0) return false

  const attachments = await Promise.all(
    [...activeIds].map((messageId) =>
      ctx.db
        .query('attachments')
        .withIndex('by_messageId', (q) => q.eq('messageId', messageId))
        .collect()
    ),
  )

  return attachments.flat().some((attachment) => isAttachmentImage(attachment.mediaType))
}

export async function _hasActiveMedia(
  ctx: QueryCtx,
  { streamId, generation }: StreamExecutionArgs,
) {
  const stream = await ctx.db.get(streamId)
  return ownsExecution(stream, { streamId, generation })
    ? getActiveMediaState(ctx, stream)
    : false
}

/** Reads stop state without putting ordinary seam checks in a mutation's read set. */
export async function _getStopState(
  ctx: QueryCtx,
  { streamId, generation }: StreamExecutionArgs,
) {
  const stream = await ctx.db.get(streamId)
  if (!ownsExecution(stream, { streamId, generation })) {
    return 'stopped' as const
  }
  return stream.stopAt ? ('requested' as const) : ('active' as const)
}
