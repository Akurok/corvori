'use node'

import type { ProgramState } from '@cv/core/workspace/program'
import { internal } from '../../_generated/api'
import type { ActionCtx } from '../../_generated/server'
import type { StreamExecutionArgs } from '../../validators/streams'
import { postSidecar } from '../sidecar'

export async function probe(ctx: ActionCtx, args: StreamExecutionArgs) {
  const refs = await ctx.runQuery(internal.streams._parkedPrograms, args)
  if (!refs.length) return
  const statuses = await Promise.all(
    refs.map(ref =>
      postSidecar<ProgramState>('/workspace/programs/advance', {
        ...ref,
        replies: [],
        parked: true,
      }, AbortSignal.timeout(10_000)).catch(() => undefined)
    ),
  )
  const lost = statuses.some(state => state?.state !== 'running')
  await ctx.runMutation(internal.streams._checkedPrograms, { ...args, lost })
}
