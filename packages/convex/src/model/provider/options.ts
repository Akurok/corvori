import type { SharedV3ProviderOptions } from '@ai-sdk/provider'
import { normalizeReasoningEffort } from '@cv/core/model-reasoning'
import { parseModelReference } from '@cv/core/model-reference'
import type { ProviderTransportObserver } from '@cv/core/provider-continuity'
import { OPENAI_COMPATIBLE_PROVIDER_KEY } from '@cv/core/provider-registry'
import type { ReasoningEffort } from '@cv/core/types/providers'
import type { LanguageModel } from 'ai'

import { error } from '../../errors'
import { usesCompatibleResponses } from './compatible/inference'
import { compatibleResponsesRequest } from './compatible/responsesMedia'
import { applyPenalties } from './inferenceOptions'
import { resolveModelReasoning } from './known'
import { createLanguageModel } from './modelFactory'
import type { ProviderPlaceholderResolvers } from './placeholders'
import { createProviderErrorFormatter } from './providerErrors'
import type { ProviderCredentials } from './providers'
import { type ReasoningValue } from './reasoningOptions'
import { applyReasoning } from './reasoningOptions'
import { applyReasoningReplayPolicy } from './reasoningReplay'
import { createProviderFetch } from './request'
import { inferenceTransport } from './transports'

export { applyReasoningReplayPolicy } from './reasoningReplay'
export { getReasoningPartPolicy } from './reasoningReplay'
export { filterPromptReasoning } from './reasoningReplay'

export type ProviderOptions = {
  languageModel: LanguageModel
  formatError: (error: unknown) => string
  providerOptions?: SharedV3ProviderOptions
  reasoning?: ReasoningValue
  temperature?: number
  topP?: number
  frequencyPenalty?: number
  presencePenalty?: number
}

export type ProviderRequestOptions = {
  observeTransport?: ProviderTransportObserver
  /** Supplies lazy resolvers for configured templates and transport defaults. */
  placeholderResolvers?: ProviderPlaceholderResolvers
  onRequest?: (body: Record<string, unknown>) => void
  fetch?: typeof globalThis.fetch
}

export async function getProviderOptions(
  model?: string,
  reasoningEffort?: ReasoningEffort,
  credentials?: ProviderCredentials | null,
  request: ProviderRequestOptions = {},
): Promise<ProviderOptions> {
  if (!model) {
    error('No model provided')
  }
  if (!credentials?.providerId) {
    error(
      `No provider configured for model "${model}". Please add a provider with this model in Settings → Models.`,
    )
  }

  model = parseModelReference(model).modelId
  if (credentials.model?.available === false) {
    error(
      'This model is no longer listed. Refresh discovery or choose another model in provider settings.',
    )
  }

  const transport = inferenceTransport(credentials, request.observeTransport)
  const providerId = credentials.providerId
  const compatibleResponses = usesCompatibleResponses(providerId, credentials.baseURL)
  const reasoning = resolveModelReasoning(providerId, credentials.model?.reasoning) // prettier-ignore
  const normalizedEffort = normalizeReasoningEffort(reasoningEffort, reasoning)
  const { formatError, trackCredentials } = createProviderErrorFormatter(
    credentials.apiKey,
  )

  const requestFetch = createProviderFetch({
    providerId,
    reasoning,
    reasoningEffort: normalizedEffort,
    extraParameters: credentials.model?.extraParameters,
    extraHeaders: credentials.extraHeaders,
    placeholderResolvers: request.placeholderResolvers,
    onRequest: request.onRequest,
    trackCredentials,
    fetch: request.fetch ?? transport?.fetch,
    transformRequest: compatibleResponses
      ? compatibleResponsesRequest
      : transport?.transformRequest,
  })

  const created = await createLanguageModel(
    providerId,
    model,
    credentials,
    reasoning,
    normalizedEffort,
    requestFetch,
  )

  let result: ProviderOptions = {
    languageModel: await applyReasoningReplayPolicy(created, providerId),
    formatError,
    ...(compatibleResponses && {
      providerOptions: {
        openai: { passThroughUnsupportedFiles: true, store: false },
      },
    }),
  }
  result = await applyReasoning(result, providerId, model, normalizedEffort)
  result = applyPenalties(result, providerId, credentials.model?.inference)

  if (transport) {
    result = {
      ...result,
      languageModel: await transport.wrap(result.languageModel),
      reasoning: result.reasoning,
      providerOptions: {
        ...result.providerOptions,
        openai: { ...result.providerOptions?.openai, ...transport.options },
      },
    }
  }

  return result
}

/** Whether the selected connection has a transport for embedded chat clips. */
export function supportsAttachmentClips(providerId?: string) {
  return providerId === 'openrouter'
    || providerId === OPENAI_COMPATIBLE_PROVIDER_KEY
}
