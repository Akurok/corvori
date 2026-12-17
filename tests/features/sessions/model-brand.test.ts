import { modelBrand } from '@/lib/chat/model-brand'
import { modelReference } from '@cv/core/model-reference'
import { expect, test } from 'bun:test'

test('recognizes routed and direct IDs for the supported model brands', () => {
  expect(modelBrand(modelReference('router', 'openai/gpt-oss-120b'), 'Coding')).toBe(
    'openai',
  )
  expect(modelBrand(modelReference('router', 'anthropic/claude-sonnet-4'), 'Gemini'))
    .toBe('anthropic')
  expect(modelBrand('deepseek-r1:8b')).toBe('deepseek')
  expect(modelBrand('Qwen3.5-Plus')).toBe('qwen')
  expect(modelBrand('moonshotai/kimi-k2.5')).toBe('moonshot')
  expect(modelBrand('moonshot-v1-8k')).toBe('moonshot')
  expect(modelBrand('models/gemini-2.5-pro')).toBe('gemini')
  expect(modelBrand('google/gemma-3')).toBe('gemini')
  expect(modelBrand('nvidia/llama-3.1-nemotron-ultra-253b-v1')).toBe('nvidia')
  expect(modelBrand('nemotron-3-ultra')).toBe('nvidia')
  expect(modelBrand(modelReference('router', 'z-ai/glm-5.1'))).toBe('zai')
  expect(modelBrand('GLM-4.7')).toBe('zai')
  expect(modelBrand('MiniMaxAI/MiniMax-M2.7')).toBe('minimax')
})

test('falls back to a model label and leaves unrelated names generic', () => {
  expect(modelBrand('opaque-alias', 'Claude Opus 4')).toBe('anthropic')
  expect(modelBrand('opaque-alias', 'MiniMax M2.7')).toBe('minimax')
  expect(modelBrand('local/gpt-neox-20b')).toBeUndefined()
  expect(modelBrand('custom/agent-for-qwen')).toBeUndefined()
  expect(modelBrand('google/other-model')).toBeUndefined()
  expect(modelBrand('local/adapter-for-nemotron', 'Compatible with GLM')).toBeUndefined()
  expect(modelBrand('unrelated', 'compatible with Gemini')).toBeUndefined()
})
