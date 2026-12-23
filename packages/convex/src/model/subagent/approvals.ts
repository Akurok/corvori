import { isReviewableToolApproval } from '@cv/core/utils/tool-parts'
import { acceptsExecApproval } from '@cv/core/workspace/exec'

import type { Id } from '../../_generated/dataModel'
import type { AuthQueryCtx } from '../../functions'
import { getProcessingSegmentRow } from '../messageContents'
import { getActiveStream, requireAccess } from '../session/memberships'
import { getApprovals } from '../session/state'

/** Lists child approval requests for members of the main session. */
export async function pendingApprovals(
  ctx: AuthQueryCtx,
  { sessionId }: { sessionId: Id<'sessions'> },
) {
  await requireAccess(ctx, sessionId, ctx.userId)
  const children = await ctx.db
    .query('sessions')
    .withIndex('by_parentSessionId', (q) => q.eq('parent.sessionId', sessionId))
    .collect()

  const pending = await Promise.all(
    children.map(async (child) => {
      const stream = await getActiveStream(ctx, child._id)
      if (
        !stream
        || (stream.state.phase !== 'awaiting_approval'
          && !acceptsExecApproval(stream))
      ) return null
      const row = await getProcessingSegmentRow(ctx, stream)
      if (!row) return null
      if (!row.parts.some(isReviewableToolApproval)) return null
      const agent = await ctx.db.get(stream.agentId)
      return {
        sessionId: child._id,
        agentId: stream.agentId,
        title: child.title,
        agentName: agent?.name ?? 'Sub-agent',
        mode: child.mode,
        toolApprovals: await getApprovals(ctx, child._id),
        parts: row.parts.filter(isReviewableToolApproval),
      }
    }),
  )
  return pending.filter((request) => request !== null)
}
