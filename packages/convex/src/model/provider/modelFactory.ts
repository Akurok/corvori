import { providerFeatures } from '@cv/core/provider-registry'
import type { ModelReasoning } from '@cv/core/types'
import type { ReasoningEffort } from '@cv/core/types/providers'
import type { LanguageModel, LanguageModelMiddleware } from 'ai'

import { error } from '../../errors'
import { providerRequiresBaseURL } from './known'
import type { ProviderCredentials } from './providers'
import { getOllamaThink } from './reasoningOptions'

// Providers that do not need inline reasoning tag extraction.
export const FIRST_PARTY_PROVIDERS = new Set([
  'anthropic',
  'deepseek',
  'mistral',
  'openai',
  'openrouter',
  'ollama',
])

export async function createLanguageModel(
  providerId: string,
  modelId: string,
  credentials?: ProviderCredentials,
  reasoning?: ModelReasoning,
  reasoningEffort?: ReasoningEffort,
  requestFetch?: typeof fetch,
): Promise<LanguageModel> {
  const baseURL = credentials?.baseURL

  const managedAccount = providerFeatures(
    providerId,
    credentials?.auth,
  ).accountSignIn

  const apiKey = managedAccount
    ? 'sidecar-managed'
    : credentials?.apiKey || undefined

  if (providerRequiresBaseURL(providerId) && !baseURL) {
    error('Provider URL not specified.')
  }

  const { inferenceAdapter } = await import('./inferenceFactory')
  const adapter = await inferenceAdapter(providerId)
  return adapter({
    providerId,
    modelId,
    baseURL,
    apiKey,
    reasoning,
    reasoningEffort,
    requestFetch,
  })
}

export async function createOllamaModel(
  modelId: string,
  baseURL: string | undefined,
  apiKey: string | undefined,
  reasoning: ModelReasoning | undefined,
  reasoningEffort: ReasoningEffort | undefined,
  requestFetch: typeof fetch | undefined,
): Promise<LanguageModel> {
  const [{ createOllama }, { wrapLanguageModel }] = await Promise.all([
    import('ai-sdk-ollama'),
    import('ai'),
  ])

  let abortSignal: AbortSignal | undefined

  const fetchWithAbort = ((input: RequestInfo | URL, init?: RequestInit) => {
    const signals = [init?.signal, abortSignal].filter((s): s is AbortSignal => s != null) // prettier-ignore
    const signal = signals.length ? AbortSignal.any(signals) : undefined
    return (requestFetch ?? fetch)(input, { ...init, signal })
  }) as typeof fetch // Bun fix

  const model = createOllama({ baseURL, apiKey, fetch: fetchWithAbort })(
    modelId,
    // ollama-js omits Ollama's documented `max` value from its current type.
    { think: getOllamaThink(reasoning, reasoningEffort) as never },
  )

  // Fix for Ollama not forwarding the AI SDK's `abortSignal`
  const abortMiddleware: LanguageModelMiddleware = {
    wrapStream: async ({ doStream, params }) => {
      abortSignal = params.abortSignal
      return doStream()
    },
  }

  return wrapLanguageModel({ model, middleware: abortMiddleware })
}
