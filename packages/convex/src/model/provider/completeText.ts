'use node'

import type { ModelMessage } from '@ai-sdk/provider-utils'
import type { ReasoningEffort } from '@cv/core/types'

import { generationOptions } from './inferenceOptions'
import type { ProviderCredentials } from './providers'

type Completion =
  & {
    modelId: string
    effort?: ReasoningEffort
    stream?: boolean
    sendReasoning?: boolean
    credentials: ProviderCredentials
    cacheId: string
    maxOutputTokens?: number
  }
  & (
    | { system: string; prompt: string; messages?: never }
    | { system?: string; messages: ModelMessage[]; prompt?: never }
  )

/** Runs a single text completion with the connection's supported transport. */
export async function completeText(request: Completion) {
  const [{ getProviderOptions }, { generateText, streamText }] = await Promise.all([
    import('./options'),
    import('ai'),
  ])
  const resolved = await getProviderOptions(
    request.modelId,
    request.effort,
    request.credentials,
    { placeholderResolvers: { cacheId: () => request.cacheId } },
  )

  const generate = request.stream || request.credentials.auth === 'chatgpt'
    ? streamText
    : generateText
  return generate({
    model: resolved.languageModel,
    system: request.system,
    ...(request.messages ? { messages: request.messages } : { prompt: request.prompt }),
    maxRetries: 1,
    ...generationOptions(resolved, request.maxOutputTokens),
    ...(request.sendReasoning === false && { reasoning: undefined }),
  })
}
