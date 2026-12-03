import type { Doc } from '../../_generated/dataModel'
import type { MutationCtx, QueryCtx } from '../../_generated/server'
import { sharedSessionId } from '../../lib/subagent'
import type { StreamExecutionArgs } from '../../validators/streams'
import { getProcessingSegmentRow } from '../messageContents'
import { notifyToolApprovals } from '../notifications/records'
import { settleRequest } from '../notifications/requests'
import { ownsExecution } from '../stream/execution'

type Child = {
  type: string
  programId: string
  toolCallId: string
  state: string
  programStarted?: boolean
}

function pendingChild(part: unknown): part is Child {
  const child = part as Partial<Child> | null
  return !!child?.programId && child.state === 'approval-requested'
}

/** Preserves user decisions committed during a sibling's streaming patch. */
export function mergeProgramDecisions(saved: unknown[], incoming: unknown[]) {
  const answered = new Map(
    saved.filter((part): part is Child =>
      pendingChild(part) || answeredChild(part)
    ).map(part => [part.toolCallId, part]),
  )
  return incoming.map(part =>
    pendingChild(part) ? answered.get(part.toolCallId) ?? part : part
  )
}

function answeredChild(part: unknown): part is Child {
  const child = part as Partial<Child> | null
  return !!child?.programId && !child.programStarted
    && (child.state === 'approval-responded' || child.state === 'output-denied')
}

export async function readDecisions(ctx: QueryCtx, args: StreamExecutionArgs) {
  const stream = await ctx.db.get(args.streamId)
  if (!ownsExecution(stream, args)) return []
  const row = await getProcessingSegmentRow(ctx, stream)
  return row?.parts.filter(answeredChild) ?? []
}

/** Exposes the usual approval controls while an independent sibling is still executing. */
export async function publishReview(
  ctx: MutationCtx,
  stream: Doc<'streams'>,
  row: Doc<'messageContents'>,
  next: unknown[],
) {
  const pending = next.filter(pendingChild)
  if (Boolean(stream.programApprovalPending) !== Boolean(pending.length)) {
    await ctx.db.patch(stream._id, {
      programApprovalPending: pending.length ? true : undefined,
    })
  }
  const known = new Set(
    row.parts.filter(pendingChild).map(part => part.toolCallId),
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
  if (!pending.some(part => !known.has(part.toolCallId))) return
  const session = await ctx.db.get(stream.sessionId)
  if (session) await notifyToolApprovals(ctx, stream, sharedSessionId(session))
}
