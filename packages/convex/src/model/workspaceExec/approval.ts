import { isPendingAskPart } from '@cv/core/utils/ask'
import { isReviewableToolApproval } from '@cv/core/utils/tool-parts'
import type { Doc } from '../../_generated/dataModel'
import type { MutationCtx, QueryCtx } from '../../_generated/server'
import { sharedSessionId } from '../../lib/subagent'
import type { StreamExecutionArgs } from '../../validators/streams'
import { pendingPathCall, queuePathRecheck } from '../chat/pendingPathApprovals'
import { getProcessingSegmentRow } from '../messageContents'
import { notifyQuestions, notifyToolApprovals } from '../notifications/records'
import { settleRequest } from '../notifications/requests'
import { getApprovals } from '../session/state'
import { ownsExecution } from '../stream/execution'

type Child = {
  type: string
  scriptId: string
  toolCallId: string
  state: string
  scriptStarted?: boolean
  scriptWaitingForInput?: boolean
  scriptTaskPending?: boolean
}

function pendingChild(part: unknown): part is Child {
  const child = part as Partial<Child> | null
  return !!child?.scriptId && child.state === 'approval-requested'
}

/** Preserves user decisions committed during a sibling's streaming patch. */
export function mergeScriptDecisions(saved: unknown[], incoming: unknown[]) {
  const answered = new Map(
    saved.filter((part): part is Child =>
      pendingChild(part) || answeredChild(part)
    ).map(part => [part.toolCallId, part]),
  )
  return incoming.map(part => {
    const child = part as Partial<Child>
    const pending = pendingChild(child) || (
      child?.scriptId && child.state === 'input-available'
      && (child.scriptWaitingForInput || child.scriptTaskPending)
    )
    return pending && child.toolCallId
      ? answered.get(child.toolCallId) ?? part
      : part
  })
}

function answeredChild(part: unknown): part is Child {
  const child = part as Partial<Child> | null
  return !!child?.scriptId && !child.scriptStarted
    && (child.state === 'approval-responded' || child.state === 'output-denied'
      || ((child.scriptWaitingForInput === true
        || child.scriptTaskPending === true)
        && (child.state === 'output-available'
          || child.state === 'output-error')))
}

export async function readDecisions(ctx: QueryCtx, args: StreamExecutionArgs) {
  const stream = await ctx.db.get(args.streamId)
  if (!ownsExecution(stream, args)) return []
  const row = await getProcessingSegmentRow(ctx, stream)
  return row?.parts.filter(answeredChild) ?? []
}

export function isPendingScriptQuestion(part: unknown) {
  return isPendingAskPart(part)
    && (part as Partial<Child>).scriptWaitingForInput === true
}

/** Publishes a nested question even when an independent call is still running. */
export async function publishScriptQuestions(
  ctx: MutationCtx,
  stream: Doc<'streams'>,
  row: Doc<'messageContents'>,
  next: unknown[],
) {
  const known = new Set(
    row.parts.filter(isPendingAskPart).map(part => part.toolCallId),
  )
  const pending = next.some(isPendingScriptQuestion)
  if (pending !== Boolean(stream.execInputPending)) {
    await ctx.db.patch(stream._id, {
      execInputPending: pending ? true : undefined,
    })
  }
  const fresh = next.some(part =>
    isPendingAskPart(part)
    && !known.has(part.toolCallId) && isPendingScriptQuestion(part)
  )
  if (fresh) await notifyQuestions(ctx, stream, stream.sessionId)
}

/** Exposes the usual approval controls while an independent sibling is still executing. */
export async function publishReview(
  ctx: MutationCtx,
  stream: Doc<'streams'>,
  row: Doc<'messageContents'>,
  next: unknown[],
) {
  const pending = next.filter(pendingChild)
  if (Boolean(stream.execApprovalPending) !== Boolean(pending.length)) {
    await ctx.db.patch(stream._id, {
      execApprovalPending: pending.length ? true : undefined,
    })
  }
  const known = new Map(
    row.parts.filter(pendingChild).map(part => [part.toolCallId, part]),
  )
  for (const item of next) {
    const part = item as Partial<Child> | null
    if (
      part?.state === 'output-error' && part.toolCallId
      && known.has(part.toolCallId)
    ) {
      await settleRequest(ctx, {
        streamId: stream._id,
        messageId: row.messageId,
        contentId: row._id,
        toolCallId: part.toolCallId,
      }, 'unavailable')
    }
  }
  const freshPaths = pending.filter(part =>
    !known.has(part.toolCallId) && pendingPathCall(part)
  )
  if (freshPaths.length) {
    const { paths } = await getApprovals(ctx, stream.sessionId)
    if (paths?.length) {
      await queuePathRecheck(ctx, stream, paths, {
        callIds: new Set(freshPaths.map(part => part.toolCallId)),
      })
    }
  }
  const reviewable = pending.some(part =>
    isReviewableToolApproval(part)
    && !isReviewableToolApproval(known.get(part.toolCallId))
  )
  if (!reviewable) return
  const session = await ctx.db.get(stream.sessionId)
  if (session) await notifyToolApprovals(ctx, stream, sharedSessionId(session))
}
