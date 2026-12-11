'use node'

import { usableContextWindow } from '@cv/core/discovered-model'

import { internal } from '../../_generated/api'
import type { ActionCtx } from '../../_generated/server'
import type { StreamCommand, StreamExecutionArgs } from '../../validators/streams'
import { canCheckCompactionThreshold } from './historyBoundary'
import { reachesCompactionThreshold, type RequestToEstimate } from './requestTokens'

export { reachesCompactionThreshold } from './requestTokens'

type Setup = RequestToEstimate & {
  stream: { command: StreamCommand }
  modelId?: string
  manualCompactionQueued?: boolean
  contextWindow?: number
  trimContext?: boolean
}

export async function compactBeforeDispatch(
  ctx: ActionCtx,
  execution: StreamExecutionArgs,
  setup: Setup,
) {
  if (setup.manualCompactionQueued && setup.stream.command.kind !== 'compact') {
    const started = await ctx.runMutation(
      internal.streams._startManualCompaction,
      execution,
    )
    if (started) return true
  }
  if (setup.trimContext) return false
  if (!canCheckCompactionThreshold(setup.stream.command)) return false
  const contextWindow = usableContextWindow(setup.contextWindow)
  if (!contextWindow || !setup.modelId) return false
  if (!(await reachesCompactionThreshold(setup, contextWindow))) return false

  return ctx.runMutation(internal.streams._compactAtThreshold, {
    ...execution,
    modelId: setup.modelId,
    contextWindow,
  })
}
