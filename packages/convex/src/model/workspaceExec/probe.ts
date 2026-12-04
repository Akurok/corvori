'use node'

import { internal } from '../../_generated/api'
import type { ActionCtx } from '../../_generated/server'
import type { StreamExecutionArgs } from '../../validators/streams'
import { checkScript } from './status'

export async function probe(ctx: ActionCtx, args: StreamExecutionArgs) {
  const refs = await ctx.runQuery(internal.streams._parkedExecScripts, args)
  if (!refs.length) return
  const statuses = await Promise.all(refs.map((ref) => checkScript(ref, true)))
  const lost = statuses.some((state) =>
    state?.state === 'lost'
    || state?.state === 'failed'
    || state?.state === 'complete'
  )
  await ctx.runMutation(internal.streams._checkedExecScripts, { ...args, lost })
}
