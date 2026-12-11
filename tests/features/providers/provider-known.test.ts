/// <reference types="bun-types" />
import { inferenceAdapter } from '@cv/convex/model/provider/inferenceFactory'
import { getProviderDefinition, providerReasoningField, providerRequiresBaseURL, resolveModelReasoning } from '@cv/convex/model/provider/known'
import { findModelSelection } from '@cv/convex/model/provider/providers'
import { OPENAI_COMPATIBLE_PROVIDER_KEY } from '@cv/core/provider-registry'
import { describe, expect, test } from 'bun:test'

describe('provider definitions', () => {
  test('unregistered types cannot resolve a definition or an inference adapter', async () => {
    expect(() => getProviderDefinition('opencode')).toThrow(
      'Unsupported provider type',
    )
    await expect(inferenceAdapter('constructor')).rejects.toThrow(
      'Unsupported provider type',
    )
  })

  test('Qwen provides binary thinking defaults without assuming an endpoint', () => {
    const qwen = getProviderDefinition('qwen')
    expect(qwen.reasoningField).toBe('reasoning_content')
    expect(qwen.defaultReasoning).toEqual({
      type: 'binary',
      parameter: 'enable_thinking',
    })
  })

  test('Qwen declares its extended reasoning response field', () => {
    expect(providerReasoningField('qwen')).toBe('reasoning_content')
    expect(providerReasoningField('openai')).toBeUndefined()
    expect(
      providerReasoningField(OPENAI_COMPATIBLE_PROVIDER_KEY),
    ).toBeUndefined()
  })

  test('Qwen requires a configured endpoint for chat completions', () => {
    expect(providerRequiresBaseURL('qwen')).toBe(true)
    expect(providerRequiresBaseURL(OPENAI_COMPATIBLE_PROVIDER_KEY)).toBe(true)
    expect(providerRequiresBaseURL('openai')).toBe(false)
  })

  test('OpenAI-compatible connections use the default effort ladder', () => {
    expect(resolveModelReasoning(OPENAI_COMPATIBLE_PROVIDER_KEY)).toEqual({
      type: 'effort',
      efforts: ['low', 'medium', 'high'],
    })
  })

  test('Ollama exposes its native binary reasoning parameter', () => {
    expect(getProviderDefinition('ollama').binaryReasoningParameter).toBe(
      'think',
    )
    expect(
      resolveModelReasoning('ollama', {
        type: 'binary',
        parameter: 'enable_thinking',
      }),
    ).toEqual({ type: 'binary', parameter: 'think' })
    expect(
      resolveModelReasoning('ollama', {
        type: 'binary',
        parameter: 'custom_thinking_key',
      }),
    ).toEqual({ type: 'binary', parameter: 'custom_thinking_key' })
  })

  test('explicit model reasoning overrides provider defaults', () => {
    expect(
      resolveModelReasoning('qwen', {
        type: 'effort',
        efforts: ['high', 'xhigh', 'max'],
      }),
    ).toEqual({
      type: 'effort',
      efforts: ['high', 'xhigh', 'max'],
    })
  })

  test('resolved Qwen model metadata carries binary reasoning', () => {
    expect(
      findModelSelection(
        [
          {
            id: 'qwen',
            enabled: true,
            models: [{ id: 'qwen3.8-max' }],
          },
        ],
        'qwen3.8-max',
      )?.reasoning,
    ).toEqual({ type: 'binary', parameter: 'enable_thinking' })
  })

  test('session model metadata excludes provider inference configuration', () => {
    expect(
      findModelSelection(
        [
          {
            id: 'openai',
            enabled: true,
            models: [
              { id: 'model', inference: { temperature: 0.3, topP: 0.7 } },
            ],
          },
        ],
        'model',
      ),
    ).toEqual({
      id: 'model',
      label: undefined,
      contextWindow: undefined,
      reasoning: {
        type: 'effort',
        efforts: ['low', 'medium', 'high'],
      },
      extraParameters: undefined,
    })
  })
})
