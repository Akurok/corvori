'use node'

import type { ReasoningEffort } from '@cv/core/types'

import type { ProviderCredentials } from './providers'

type Completion = {
  modelId: string
  effort?: ReasoningEffort
  sendReasoning?: boolean
  credentials: ProviderCredentials
  cacheId: string
  system: string
  prompt: string
  maxOutputTokens: number
}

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

  const generate = request.credentials.auth === 'chatgpt'
    ? streamText
    : generateText
  return generate({
    model: resolved.languageModel,
    system: request.system,
    prompt: request.prompt,
    maxRetries: 1,
    maxOutputTokens: request.maxOutputTokens,
    providerOptions: resolved.providerOptions,
    ...(request.sendReasoning !== false && { reasoning: resolved.reasoning }),
  })
}
