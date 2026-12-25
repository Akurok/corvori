import type { MutationCtx } from '../../_generated/server'
import { removeForSession } from '../notifications/records'
import { revokeMembership } from '../session/memberships'
import { children, type Page } from './access'

/** Retire shared transcripts when the audience changes. Old context stays private. */
export async function retireConversations(ctx: MutationCtx, page: Page) {
  if (page.sessionId) {
    const sessionId = page.sessionId
    await removeForSession(ctx, sessionId)
    const rows = await ctx.db.query('userSessions').withIndex('by_sessionId',
      q => q.eq('sessionId', sessionId)).collect()
    for (const row of rows) await revokeMembership(ctx, row)
    await ctx.db.patch(page._id, { sessionId: undefined })
    const session = await ctx.db.get(sessionId)
    if (session) {
      await ctx.db.patch(sessionId, { settings: { ...session.settings, disabled: true } })
    }
  }
  for (const child of await children(ctx, page._id)) await retireConversations(ctx, child)
}
