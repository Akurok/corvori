'use node'

import { api } from '../../_generated/api'
import type { Id } from '../../_generated/dataModel'
import type { ActionCtx } from '../../_generated/server'
import { error } from '../../errors'
import { postSidecar } from '../sidecar'

export async function ticket(ctx: ActionCtx, sessionId: Id<'sessions'>) {
  const grant = await ctx.runQuery(api.sessions.browserAccess, { sessionId })
  if (!grant) error('Browser access denied', 403)
  return postSidecar<{ ticket: string }>('/browser/ticket', grant)
}
