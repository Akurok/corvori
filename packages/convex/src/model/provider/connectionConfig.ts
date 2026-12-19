import { compatibleModelsURL } from '@cv/core/compatible-endpoint'
import { modelMetadata, usableContextWindow } from '@cv/core/discovered-model'
import { limitError } from '@cv/core/limit-errors'
import { MAX_PROVIDER_MODELS } from '@cv/core/limits'
import { parseModelExtraParameters } from '@cv/core/model-parameters'
import { parseProviderExtraHeaders } from '@cv/core/provider-headers'
import {
  OPENAI_COMPATIBLE_PROVIDER_KEY,
  providerDefinition,
  providerFeatures,
} from '@cv/core/provider-registry'
import type { ModelEntry } from '@cv/core/types'

import type { Doc } from '../../_generated/dataModel'
import type { MutationCtx } from '../../_generated/server'
import { error } from '../../errors'
import type { CreateModelProviderArgs } from '../../validators/providers'
import { normalizeConfiguredReasoning, requireProviderKey } from './known'

export function validateConnection(args: CreateModelProviderArgs) {
  assertModelsWithinCap(args.models)
  parseProviderExtraHeaders(args.extraHeaders)

  const auth = args.auth ?? 'apiKey'
  requireProviderKey(args.key)
  if (!providerDefinition(args.key).authentication[auth])
    error('Provider does not support this authentication method', 400)

  if (args.modelDiscoveryURL?.trim()) {
    if (args.key !== OPENAI_COMPATIBLE_PROVIDER_KEY) {
      error('Model Discovery URL is only available for Other providers', 400)
    }
    try {
      compatibleModelsURL(args)
    } catch (cause) {
      error(cause instanceof Error ? cause.message : 'Invalid discovery URL')
    }
  }

  const features = providerFeatures(args.key, auth)
  if (features.fixedEndpoint && (args.baseURL || args.extraHeaders))
    error('Account connections use fixed provider endpoints', 400)
  if (!features.catalogOnly) return
  const hasManualModels = args.models.some((model) => model.source !== 'discovered') // prettier-ignore
  if (hasManualModels) {
    error('Choose subscription models from discovery', 400)
  }
}

function assertModelsWithinCap(models: ModelEntry[]) {
  if (models.length > MAX_PROVIDER_MODELS) {
    error(limitError('providerModels'), 400)
  }
  const ids = new Set<string>()
  for (const model of models) {
    if (!model.id.trim()) error('Model ID is required', 400)
    if (ids.has(model.id.trim()))
      error('Duplicate model ID in this connection', 400)
    ids.add(model.id.trim())
    assertModelConfig(model)
  }
}

function assertModelConfig(model: ModelEntry) {
  const { outputTokens, trimContext, contextWindow } = model
  if (outputTokens !== undefined) {
    if (!Number.isSafeInteger(outputTokens) || outputTokens <= 0) {
      error('Output tokens must be a positive integer', 400)
    }
  }
  const invalidWindow =
    contextWindow !== undefined &&
    (!Number.isFinite(contextWindow) || contextWindow < 0)
  if (invalidWindow) {
    error('Context window must be non-negative', 400)
  }
  if (trimContext && !usableContextWindow(contextWindow)) {
    error('Set a positive context window to enable trimming', 400)
  }

  try {
    parseModelExtraParameters(model.extraParameters)
  } catch (err) {
    error(err instanceof Error ? err.message : 'Invalid extra parameters', 400)
  }

  if (model.reasoning?.type === 'binary' && !model.reasoning.parameter.trim()) {
    error('Binary thinking parameter cannot be empty', 400)
  }

  if (model.reasoning?.type === 'effort') {
    const unique = new Set(model.reasoning.efforts)
    if (unique.size !== model.reasoning.efforts.length) {
      error('Reasoning efforts cannot contain duplicates', 400)
    }
  }
}

export function normalizeProviderModels(
  providerId: string,
  models: ModelEntry[],
): ModelEntry[] {
  return models.map((model) => {
    const reasoning = normalizeConfiguredReasoning(providerId, model.reasoning)
    const inference = Object.keys(model.inference ?? {}).length
      ? model.inference
      : undefined
    if (reasoning === model.reasoning && inference === model.inference) {
      return model
    }
    return { ...model, reasoning, inference }
  })
}

/** Derives availability and provider defaults from the last complete catalog. */
export async function validateCatalogModels(
  ctx: MutationCtx,
  provider: Doc<'modelProviders'>,
  models: ModelEntry[],
) {
  const generation = provider.discovery?.generation
  const rows = generation
    ? await ctx.db
        .query('modelCatalog')
        .withIndex('by_connection_generation_order', (q) =>
          q.eq('connectionId', provider._id).eq('generation', generation),
        )
        .collect()
    : []

  const ids = new Set(rows.map((row) => row.model.id))

  return models.map((model) => {
    const saved = provider.models.find(
      (current) => current.id === model.id && current.source === 'discovered',
    )
    const requiresDiscovery =
      model.source === 'discovered' && !ids.has(model.id) && !saved
    if (requiresDiscovery) {
      error('Refresh discovery before enabling this model', 400)
    }

    const discovered = rows.find((row) => row.model.id === model.id)?.model
    const available = generation ? ids.has(model.id) : saved?.available

    return {
      ...model,
      available: model.source === 'discovered' ? available : undefined,
      ...(discovered ? { discovered: modelMetadata(discovered) } : {}),
    }
  })
}
