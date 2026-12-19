import { type Infer, v } from 'convex/values'

import { itemCategoryEdit } from './userCategories'

export const reasoningTierValidator = v.union(
  v.literal('low'),
  v.literal('medium'),
  v.literal('high'),
  v.literal('xhigh'),
  v.literal('max'),
)

export const modelReasoningValidator = v.union(
  v.object({
    type: v.literal('effort'),
    efforts: v.array(reasoningTierValidator),
  }),
  v.object({
    type: v.literal('binary'),
    parameter: v.string(),
  }),
  v.object({ type: v.literal('none') }),
)

export const inferenceParametersValidator = v.object({
  temperature: v.optional(v.number()),
  topP: v.optional(v.number()),
  frequencyPenalty: v.optional(v.number()),
  presencePenalty: v.optional(v.number()),
  repeatPenalty: v.optional(v.number()),
})

export const providerAuthValidator = v.union(
  v.literal('apiKey'),
  v.literal('chatgpt'),
)

const connectionFields = {
  name: v.optional(v.string()),
  auth: v.optional(providerAuthValidator),
  modelDiscoveryURL: v.optional(v.string()),
}

const modelSelectionFields = {
  id: v.string(),
  label: v.optional(v.string()),
  contextWindow: v.optional(v.number()),
  reasoning: v.optional(modelReasoningValidator),
  extraParameters: v.optional(v.string()),
}

export const modelSelectionValidator = v.object(modelSelectionFields)

/** Provider-reported defaults, kept separate from explicit model settings. */
export const modelMetadataValidator = v.object({
  label: v.optional(v.string()),
  contextWindow: v.optional(v.number()),
  reasoning: v.optional(modelReasoningValidator),
})

export const providerDiscoveryValidator = v.object({
  attempt: v.optional(v.string()),
  generation: v.optional(v.string()),
  attemptedAt: v.optional(v.number()),
  startedAt: v.optional(v.number()),
  refreshedAt: v.optional(v.number()),
  error: v.optional(v.string()),
  failures: v.optional(v.number()),
  retryAt: v.optional(v.number()),
  rateLimitedUntil: v.optional(v.number()),
  blocked: v.optional(v.boolean()),
})

export type ProviderDiscovery = Infer<typeof providerDiscoveryValidator>

export const modelEntryValidator = v.object({
  ...modelSelectionFields,
  outputTokens: v.optional(v.number()),
  trimContext: v.optional(v.boolean()),
  discovered: v.optional(modelMetadataValidator),
  source: v.optional(v.union(v.literal('manual'), v.literal('discovered'))),
  available: v.optional(v.boolean()),
  inference: v.optional(inferenceParametersValidator),
})

/** A model provider joined with its credential. */
export const modelProviderValidator = v.object({
  ...connectionFields,
  connectionId: v.optional(v.string()),
  ownerId: v.optional(v.string()),
  configRevision: v.optional(v.number()),
  id: v.string(),
  apiKey: v.optional(v.string()),
  baseURL: v.optional(v.string()),
  extraHeaders: v.optional(v.string()),
  enabled: v.boolean(),
  models: v.array(modelEntryValidator),
})

export const tokenUsageValidator = v.object({
  inputTokens: v.number(),
  outputTokens: v.number(),
  totalTokens: v.number(),
  cache: v.optional(
    v.object({
      readTokens: v.number(),
      inputTokens: v.number(),
    }),
  ),
})

export type TokenUsage = Infer<typeof tokenUsageValidator>

export const reasoningEffortValidator = v.union(
  reasoningTierValidator,
  v.literal('auto'),
  v.literal('none'),
)

export const createModelProviderArgsValidator = v.object({
  ...connectionFields,
  apiKey: v.optional(v.string()),
  key: v.string(),
  baseURL: v.optional(v.string()),
  extraHeaders: v.optional(v.string()),
  enabled: v.boolean(),
  models: v.array(modelEntryValidator),
})

export type CreateModelProviderArgs = Infer<
  typeof createModelProviderArgsValidator
>

export const updateModelProviderArgsValidator = v.object({
  providerId: v.id('modelProviders'),
  name: v.optional(v.string()),
  configRevision: v.optional(v.number()),
  apiKey: v.optional(v.string()),
  baseURL: v.optional(v.string()),
  modelDiscoveryURL: connectionFields.modelDiscoveryURL,
  extraHeaders: v.optional(v.string()),
  enabled: v.optional(v.boolean()),
  models: v.optional(v.array(modelEntryValidator)),
})

export type UpdateModelProviderArgs = Infer<
  typeof updateModelProviderArgsValidator
>

export const setModelInferenceArgsValidator = v.object({
  modelId: v.string(),
  inference: inferenceParametersValidator,
})

/** A model provider, without its credential. */
export const modelProviderSchema = v.object({
  ...connectionFields,
  configRevision: v.optional(v.number()),
  discovery: v.optional(providerDiscoveryValidator),
  identityKey: v.optional(v.string()),
  ownerId: v.id('users'),
  /** The provider id, e.g. 'ollama'. */
  key: v.string(),
  baseURL: v.optional(v.string()),
  /** Additional HTTP headers, stored as serialized JSON. */
  extraHeaders: v.optional(v.string()),
  enabled: v.boolean(),
  models: v.array(modelEntryValidator),
  order: v.number(),
})

export const saveProvidersArgsValidator = v.object({
  connections: v.array(
    v.object({
      ...createModelProviderArgsValidator.fields,
      clientId: v.string(),
      providerId: v.optional(v.id('modelProviders')),
      configRevision: v.optional(v.number()),
      previewId: v.optional(v.id('discoveryPreviews')),
      modelRenames: v.optional(
        v.array(v.object({ from: v.string(), to: v.string() })),
      ),
      modelCategoryEdits: v.optional(
        v.array(v.object({ modelId: v.string(), edit: itemCategoryEdit })),
      ),
    }),
  ),
  removed: v.array(
    v.object({
      providerId: v.id('modelProviders'),
      configRevision: v.number(),
    }),
  ),
})

export type SaveProvidersArgs = Infer<typeof saveProvidersArgsValidator>
export const ensureConnectionArgsValidator = v.object({
  key: v.string(),
  auth: providerAuthValidator,
  clientId: v.string(),
})

export type EnsureConnectionArgs = Infer<typeof ensureConnectionArgsValidator>
export const previewDiscoveryArgsValidator = v.object({
  ...createModelProviderArgsValidator.fields,
  providerId: v.optional(v.id('modelProviders')),
})

export type PreviewDiscoveryArgs = Infer<typeof previewDiscoveryArgsValidator>

export const previewModelDetailsArgsValidator = v.object({
  ...previewDiscoveryArgsValidator.fields,
  previewId: v.id('discoveryPreviews'),
  modelId: v.string(),
})

export type PreviewModelDetailsArgs = Infer<
  typeof previewModelDetailsArgsValidator
>
export const removedConnectionArgsValidator = v.object({
  ownerId: v.id('users'),
  connectionId: v.id('modelProviders'),
  key: v.string(),
  auth: v.optional(providerAuthValidator),
})

export type RemovedConnectionArgs = Infer<typeof removedConnectionArgsValidator>
