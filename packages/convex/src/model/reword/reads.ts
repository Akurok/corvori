import { normalizeReasoningEffort } from '@cv/core/model-reasoning'
import type { Doc, Id } from '../../_generated/dataModel'
import type { QueryCtx } from '../../_generated/server'
import { error } from '../../errors'
import type { RewordHistoryArgs, RewordReadArgs } from '../../validators/reword'
import { effectiveAgentSelection } from '../agent/modelOverride'
import { requireMessageMutation } from '../chat/messageMutationGuards'
import { getSegmentRow } from '../messageContents'
import { isTextPart, textFromParts } from '../messages'
import { withModelParts } from '../promptEvaluation/messageParts'
import { resolveModelReasoning } from '../provider/known'
import { _getProviderForModel } from '../provider/providers'
import { requireEnabled } from '../session/memberships'
import { readHistoryBoundary } from '../stream/historyBoundary'
import { findUserBySubject } from '../users'

type HistoryBounds = Omit<RewordHistoryArgs, 'cursor'>

export async function readReword(ctx: QueryCtx, args: RewordReadArgs) {
  const user = await findUserBySubject(ctx, args.subject)
  if (!user) error('Profile not initialized', 409)
  const { message, session } = await requireMessageMutation(
    { ...ctx, userId: user._id, role: user.role },
    args.messageId,
  )
  requireEnabled(session)
  await requireSelection(ctx, message, args)
  const { before, after, includeFullMessage } = args.context
  const [provider, earlier, later, fullMessage] = await Promise.all([
    resolveRewordModel(ctx, session, user._id, args),
    before === 0 ? undefined : earlierContext(ctx, message),
    after === 0 ? undefined : laterContext(ctx, message),
    includeFullMessage ? messageText(ctx, message) : undefined,
  ])
  return { ...provider, earlier, later, fullMessage }
}

async function earlierContext(ctx: QueryCtx, message: Doc<'messages'>) {
  const { sessionId, _creationTime: upper } = message
  const { floor, summary } = await readHistoryBoundary(ctx, sessionId, upper, true)
  return {
    bounds: { sessionId, upper, floor, order: 'desc' } satisfies HistoryBounds,
    summary: summary ? await historyText(ctx, summary) : '',
  }
}

async function laterContext(ctx: QueryCtx, message: Doc<'messages'>) {
  const { sessionId, _creationTime: floor } = message
  const reset = await ctx.db
    .query('messages')
    .withIndex('by_sessionId_type_status',
      (q) =>
        q.eq('sessionId', sessionId).eq('type', 'contextReset').eq('status', 'done')
          .gt('_creationTime', floor))
    .order('asc')
    .first()
  return {
    bounds: {
      sessionId,
      floor,
      upper: reset?._creationTime ?? Date.now() + 1,
      order: 'asc',
    } satisfies HistoryBounds,
  }
}

async function requireSelection(
  ctx: QueryCtx,
  message: Doc<'messages'>,
  { version, part: { segmentIndex, partIndex } }: RewordReadArgs,
) {
  if (message.status !== 'done' || version !== message.selectedVersion) {
    error('This message changed. Select the text again.', 409)
  }
  const row = await getSegmentRow(ctx, message._id, version, segmentIndex)
  if (!isTextPart(row?.parts[partIndex])) error('Text selection not found', 404)
}

async function resolveRewordModel(
  ctx: QueryCtx,
  session: Doc<'sessions'>,
  userId: Id<'users'>,
  { modelId, effort }: RewordReadArgs,
) {
  const agent = session.activeAgentId && await ctx.db.get(session.activeAgentId)
  if (!agent) error('No active agent', 409)
  const current = effectiveAgentSelection(session, agent.modelOverride)
  const ownsAgent = agent.ownerId === userId
  if (modelId !== current.modelId && (!ownsAgent || agent.modelOverride)) {
    error('The requested model is not available in this chat', 403)
  }
  const credentials = await _getProviderForModel(ctx, {
    ownerId: agent.ownerId,
    modelId,
  })
  if (
    !credentials?.providerId || !credentials.model
    || credentials.model.available === false
  ) {
    error('The selected model is unavailable', 409)
  }
  const capability = resolveModelReasoning(credentials.providerId,
    credentials.model.reasoning)
  const currentEffort = normalizeReasoningEffort(current.reasoningEffort, capability)
  const requestedEffort = normalizeReasoningEffort(effort, capability)
  if (
    (!ownsAgent || agent.modelOverride?.reasoningEffort !== undefined)
    && requestedEffort !== currentEffort
  ) {
    error('The requested effort is not available in this chat', 403)
  }
  return { credentials, effort: requestedEffort }
}

async function messageText(ctx: QueryCtx, message: Doc<'messages'>) {
  return textFromParts((await withModelParts(ctx, message)).parts).trim()
}

async function historyText(ctx: QueryCtx, message: Doc<'messages'>) {
  const text = await messageText(ctx, message)
  return text ? `${message.role}: ${text}\n\n` : ''
}

export async function readRewordHistory(
  ctx: QueryCtx,
  { sessionId, floor, upper, order, cursor }: RewordHistoryArgs,
) {
  const result = await ctx.db
    .query('messages')
    .withIndex('by_sessionId_status_contextEligible',
      (q) =>
        q.eq('sessionId', sessionId).eq('status', 'done').eq('contextEligible', true)
          .gt('_creationTime', floor).lt('_creationTime', upper))
    .filter((q) =>
      q.and(
        q.neq(q.field('type'), 'summary'),
        q.or(q.eq(q.field('role'), 'user'), q.eq(q.field('role'), 'assistant')),
      )
    )
    .order(order)
    .paginate({ cursor, numItems: 8, maximumRowsRead: 32 })
  return {
    page: await Promise.all(result.page.map((message) => historyText(ctx, message))),
    isDone: result.isDone,
    cursor: result.continueCursor,
  }
}
