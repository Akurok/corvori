import type { Id } from '../../_generated/dataModel'
import type { QueryCtx } from '../../_generated/server'

export async function childSessions(
  ctx: QueryCtx,
  sessionId: Id<'sessions'>,
) {
  return ctx.db
    .query('sessions')
    .withIndex('by_parentSessionId', (q) => q.eq('parent.sessionId', sessionId))
    .collect()
}
