import type { DiscoveryConnection } from '@cv/core/model-discovery'
import { OPENAI_COMPATIBLE_PROVIDER_KEY } from '@cv/core/provider-registry'

import { anthropicAdapter } from './anthropic'
import { ollamaAdapter } from './ollama'
import { chatGPTAdapter, openAIAdapter, openAICompatibleAdapter } from './openai'
import { openRouterAdapter } from './openrouter'
import type { DiscoveryAdapter } from './types'

const adapters: Record<string, DiscoveryAdapter> = {
  openai: openAIAdapter,
  anthropic: anthropicAdapter,
  openrouter: openRouterAdapter,
  ollama: ollamaAdapter,
  [OPENAI_COMPATIBLE_PROVIDER_KEY]: openAICompatibleAdapter,
}

export function discoveryAdapter(connection: DiscoveryConnection) {
  const adapter =
    connection.id === 'openai' && connection.auth === 'chatgpt'
      ? chatGPTAdapter
      : adapters[connection.id]
  if (!adapter)
    throw new Error('Model discovery is not supported for this provider')
  return adapter
}
