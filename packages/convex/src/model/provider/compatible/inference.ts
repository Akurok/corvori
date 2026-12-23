import { error } from '@cv/convex/errors'
import { compatibleBasePath } from '@cv/core/compatible-endpoint'
import { OPENAI_COMPATIBLE_PROVIDER_KEY } from '@cv/core/provider-registry'

import type { InferenceAdapter } from '../inferenceTypes'
import { withOpenAICacheUsage } from '../openai/cacheUsage'
import { withCompatibleResponsesMedia } from './responsesMedia'

export function usesCompatibleResponses(providerId: string, baseURL?: string) {
  return providerId === OPENAI_COMPATIBLE_PROVIDER_KEY
    && endpointPath(baseURL).endsWith('/responses')
}

function endpointPath(baseURL?: string) {
  return baseURL?.replace(/\/+$/, '') ?? ''
}

export const create: InferenceAdapter = async ({
  providerId,
  modelId,
  baseURL,
  apiKey,
  requestFetch,
}) => {
  if (!baseURL) error('Provider URL not specified.')
  const responses = usesCompatibleResponses(providerId, baseURL)
  const normalized = compatibleBasePath(baseURL)
  if (providerId === OPENAI_COMPATIBLE_PROVIDER_KEY && !responses) {
    const { createOpenAICompatible } = await import('@ai-sdk/openai-compatible')
    const client = createOpenAICompatible({
      name: providerId,
      baseURL: normalized,
      apiKey,
      fetch: requestFetch,
      includeUsage: true,
      supportsStructuredOutputs: true,
    })
    return withOpenAICacheUsage(client.chatModel(modelId))
  }

  const { createOpenAI } = await import('@ai-sdk/openai')
  const client = createOpenAI({
    baseURL: normalized,
    apiKey,
    fetch: requestFetch,
  })
  const model = responses
    ? await withCompatibleResponsesMedia(client.responses(modelId))
    : client.chat(modelId)
  return withOpenAICacheUsage(model)
}
