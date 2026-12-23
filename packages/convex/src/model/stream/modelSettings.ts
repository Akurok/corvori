import { usableContextWindow } from '@cv/core/discovered-model'

import type { QueryCtx } from '../../_generated/server'
import { error } from '../../errors'
import type { StreamExecutionArgs } from '../../validators/streams'
import { effectiveAgentSelection, unavailableModelOverride } from '../agent/modelOverride'
import { _getProviderForModel } from '../provider/providers'
import { ownsExecution } from './execution'

/** Reads the current model settings for a provider request. */
export async function _getStepModel(ctx: QueryCtx, execution: StreamExecutionArgs) {
  const stream = await ctx.db.get(execution.streamId)
  if (!ownsExecution(stream, execution)) return null
  const [session, agent] = await Promise.all([
    ctx.db.get(stream.sessionId),
    ctx.db.get(stream.agentId),
  ])
  if (!session || !agent) return null

  const { modelOverride } = agent
  const { modelId, reasoningEffort } = effectiveAgentSelection(session, modelOverride)
  const credentials = modelId
    ? await _getProviderForModel(ctx, { ownerId: agent.ownerId, modelId })
    : null
  const model = credentials?.model
  if (modelOverride && (!model || model.available === false)) {
    error(unavailableModelOverride(modelOverride.modelId), 409)
  }

  return {
    modelId,
    reasoningEffort,
    credentials,
    contextWindow: usableContextWindow(model?.contextWindow),
    trimContext: model?.trimContext === true,
  }
}

export type StepModel = NonNullable<Awaited<ReturnType<typeof _getStepModel>>>
