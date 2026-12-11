import { DEFAULT_BINARY_REASONING_PARAMETER, defaultModelReasoning, normalizeBinaryReasoningParameter } from '@cv/core/model-reasoning'
import { OPENAI_COMPATIBLE_PROVIDER_KEY } from '@cv/core/provider-registry'
import type { ModelReasoning } from '@cv/core/types'

import { error } from '../../errors'

export type ProviderDefinition = {
  label: string
  requiresBaseURL?: boolean
  defaultReasoning: ModelReasoning
  binaryReasoningParameter?: string
  /** Non-standard field used for reasoning in chat completion responses. */
  reasoningField?: string
}

const definitions = {
  anthropic: {
    label: 'Anthropic',
    defaultReasoning: defaultModelReasoning(),
  },
  alibaba: {
    label: 'Alibaba',
    defaultReasoning: defaultModelReasoning(),
  },
  deepseek: {
    label: 'DeepSeek',
    defaultReasoning: defaultModelReasoning(),
  },
  mistral: {
    label: 'Mistral',
    defaultReasoning: defaultModelReasoning(),
  },
  moonshotai: {
    label: 'MoonshotAI',
    defaultReasoning: defaultModelReasoning(),
  },
  ollama: {
    label: 'Ollama',
    defaultReasoning: defaultModelReasoning(),
    binaryReasoningParameter: 'think',
  },
  openai: {
    label: 'OpenAI',
    defaultReasoning: defaultModelReasoning(),
  },
  openrouter: {
    label: 'OpenRouter',
    defaultReasoning: defaultModelReasoning(),
  },
  qwen: {
    label: 'QwenCloud',
    requiresBaseURL: true,
    defaultReasoning: {
      type: 'binary',
      parameter: DEFAULT_BINARY_REASONING_PARAMETER,
    },
    binaryReasoningParameter: DEFAULT_BINARY_REASONING_PARAMETER,
    reasoningField: 'reasoning_content',
  },
  [OPENAI_COMPATIBLE_PROVIDER_KEY]: {
    label: 'Other…',
    requiresBaseURL: true,
    defaultReasoning: defaultModelReasoning(),
  },
} satisfies Record<string, ProviderDefinition>

export type ProviderKey = keyof typeof definitions

export function isProviderKey(key: string): key is ProviderKey {
  return Object.hasOwn(definitions, key)
}

export function requireProviderKey(key: string): ProviderKey {
  if (isProviderKey(key)) return key
  error(key.trim() ? 'Unsupported provider type' : 'Provider is required')
}

export function listProviderIds() {
  const { [OPENAI_COMPATIBLE_PROVIDER_KEY]: compatible, ...builtIns } = definitions
  const providers = Object.entries<ProviderDefinition>(builtIns)
  providers.sort(([, a], [, b]) => a.label.localeCompare(b.label))
  providers.push([OPENAI_COMPATIBLE_PROVIDER_KEY, compatible])
  return providers.map(([value, definition]) => ({
    value,
    label: definition.label,
    requiresBaseURL: definition.requiresBaseURL ?? false,
    defaultReasoning: definition.defaultReasoning,
    binaryReasoningParameter: definition.binaryReasoningParameter,
  }))
}

export function getProviderDefinition(providerId: string): ProviderDefinition {
  return definitions[requireProviderKey(providerId)]
}

/** Whether a provider needs a user-configured endpoint. */
export function providerRequiresBaseURL(providerId: string): boolean {
  return getProviderDefinition(providerId).requiresBaseURL ?? false
}

/** Non-standard chat response field containing streamed reasoning. */
export function providerReasoningField(providerId: string): string | undefined {
  return getProviderDefinition(providerId).reasoningField
}

export function resolveModelReasoning(
  providerId: string,
  reasoning?: ModelReasoning,
): ModelReasoning {
  return (
    normalizeConfiguredReasoning(providerId, reasoning)
      ?? getProviderDefinition(providerId).defaultReasoning
  )
}

/** Replaces the old generic binary default with a provider's native key. */
export function normalizeConfiguredReasoning(
  providerId: string,
  reasoning?: ModelReasoning,
): ModelReasoning | undefined {
  const parameter = getProviderDefinition(providerId).binaryReasoningParameter
  return normalizeBinaryReasoningParameter(reasoning, parameter)
}
