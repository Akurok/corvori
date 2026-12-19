import type { ModelMessage } from '@ai-sdk/provider-utils'
import type { Id } from '@cv/convex/_generated/dataModel'
import type { ActionCtx } from '@cv/convex/_generated/server'
import { update as updateProvider } from '@cv/convex/model/provider/connections'
import { prepare } from '@cv/convex/model/stream/engineSetup'
import { consumeProviderStep } from '@cv/convex/model/stream/engineStep'
import { _getStepModel } from '@cv/convex/model/stream/modelSettings'
import { trimProviderHistory } from '@cv/convex/model/stream/trimHistory'
import { modelReference } from '@cv/core/model-reference'
import { OPENAI_COMPATIBLE_PROVIDER_KEY } from '@cv/core/provider-registry'
import type { AgentModelOverride, ModelEntry } from '@cv/core/types'
import { expect, spyOn, test } from 'bun:test'
import { getFunctionName } from 'convex/server'
import { providerFixture } from '~/tests/helpers/provider-db'

const execution = { streamId: 'stream' as Id<'streams'>, generation: 0 }
const providerId = 'provider' as Id<'modelProviders'>
const baseModel = modelReference('provider', 'gpt-5')
const fixedModel = modelReference('provider', 'gpt-5-mini')

function requestFixture(override?: AgentModelOverride) {
  const db = providerFixture()
  const rows = [
    { role: 'user', text: 'old '.repeat(120) },
    { role: 'assistant', text: 'Previous answer.' },
    { role: 'user', text: 'Current input one.' },
    { role: 'user', text: 'Current input two.' },
    { role: 'assistant', text: 'Work in progress.' },
  ].map(({ role, text }, index) => ({
    _id: `message-${index}`,
    role,
    sender: role === 'user'
      ? { type: 'user', id: 'user' }
      : { type: 'agent', id: 'agent' },
    parts: [{ type: 'text', text }],
  }))
  const models: ModelEntry[] = [
    { id: 'gpt-5', outputTokens: 512 },
    {
      id: 'gpt-5-mini',
      outputTokens: 128,
      contextWindow: 64,
      trimContext: true,
    },
  ]
  const data = {
    session: { _id: 'session', model: { id: baseModel }, reasoningEffort: 'auto' },
    agent: { _id: 'agent', ownerId: db.ctx.userId, modelOverride: override },
    stream: {
      _id: 'stream',
      sessionId: 'session',
      agentId: 'agent',
      command: { kind: 'retry' },
      generation: execution.generation,
      state: { phase: 'streaming', processingMessageId: 'output' },
    },
    invoker: { role: 'user' },
    owner: {},
    output: { _id: 'output', parts: [], role: 'assistant' },
    environment: {},
    userCount: 1,
    agentCount: 1,
    prompts: {
      own: [
        {
          id: 'system',
          name: 'System',
          role: 'system',
          content: 'Configured instruction',
          enabled: true,
        },
      ],
      library: [],
    },
    mcpServers: [],
  }
  const provider = {
    _id: providerId,
    ownerId: db.ctx.userId,
    key: 'openai' as string,
    baseURL: 'https://provider.test/v1',
    enabled: true,
    models,
  }
  db.tables.set('agents', [data.agent])
  db.tables.set('sessions', [data.session])
  db.tables.set('streams', [data.stream])
  db.tables.set('modelProviders', [provider])
  db.tables.set('credentials', [{
    _id: 'credential',
    ownerId: provider.ownerId,
    ref: providerId,
    scope: 'provider',
    apiKey: 'fixture',
  }])
  const controls = { afterHistoryRead: undefined as (() => Promise<void>) | undefined }
  const ctx = {
    runQuery: async (ref: Parameters<typeof getFunctionName>[0]) => {
      const name = getFunctionName(ref)
      if (name === 'streams:_getContext') return data
      if (name === 'streams:_getStepModel') return _getStepModel(db.ctx, execution)
      if (name === 'streams:_getProviderHistory') return rows
      if (name === 'streams:_getProviderHistorySnapshot') {
        await controls.afterHistoryRead?.()
        return {
          identity: 'history',
          completed: rows,
          live: { notes: [], current: null },
        }
      }
      if (name === 'promptEvaluations:_input') return null
      if (name === 'promptEvaluations:_get') {
        return { evaluation: { state: 'complete' } }
      }
      if (name === 'promptEvaluations:_result') {
        return [
          { role: 'system', enabled: true, content: 'Configured instruction' },
        ]
      }
      return 'active'
    },
    runMutation: async (
      ref: Parameters<typeof getFunctionName>[0],
      args: { prefixDigest?: string },
    ) =>
      getFunctionName(ref) === 'streams:_resolveProviderCacheId'
        ? args.prefixDigest
        : true,
    storage: { store: async () => 'fixture-log' },
  } as unknown as ActionCtx
  return { ctx, rows, models, data, provider, db, controls }
}

function captureProviderRequests() {
  const calls: { url: string; body: Record<string, unknown> }[] = []
  const fetch = spyOn(globalThis, 'fetch').mockImplementation((async (url, init) => {
    calls.push({ url: String(url), body: JSON.parse(String(init?.body)) })
    return new Response('data: [DONE]\n\n', {
      headers: { 'Content-Type': 'text/event-stream' },
    })
  }) as typeof globalThis.fetch)
  return { calls, fetch }
}

async function dispatch(ctx: ActionCtx) {
  const setup = (await prepare(ctx, execution))!
  // The mock response ends without model output after capturing the request.
  await expect(
    consumeProviderStep(ctx, execution, setup, Date.now() + 5_000),
  ).rejects.toThrow()
}

test('uses the effective model’s limits and reasoning on a retry', async () => {
  const { calls, fetch } = captureProviderRequests()
  try {
    const base = requestFixture()
    const fixed = requestFixture({
      modelId: fixedModel,
      reasoningEffort: 'high',
    })
    for (const fixture of [base, fixed]) await dispatch(fixture.ctx)
    const requests = calls.map(({ body }) => body)
    expect(requests).toMatchObject([
      { model: 'gpt-5', max_output_tokens: 512 },
      {
        model: 'gpt-5-mini',
        max_output_tokens: 128,
        reasoning: { effort: 'high' },
      },
    ])
    expect(JSON.stringify(requests[0])).toContain('Previous answer.')
    const trimmed = JSON.stringify(requests[1])
    expect(trimmed).not.toContain('Previous answer.')
    expect(trimmed).toContain('Configured instruction')
    expect(trimmed).toContain('Current input one.')
    expect(trimmed).toContain('Current input two.')
    expect(trimmed).toContain('Work in progress.')
    expect(fixed.rows).toHaveLength(5)
  } finally {
    fetch.mockRestore()
  }
})

test('applies saved connection and model edits to an existing session without changing its prefix key', async () => {
  const { calls, fetch } = captureProviderRequests()
  const { ctx, data, provider, db, controls } = requestFixture()
  const reasoning = { type: 'binary', parameter: 'enable_thinking' } as const
  const extraParameters = '{"prompt_cache_key":"{{cacheId}}"}'
  const model = { id: 'gpt-5', reasoning, extraParameters }
  provider.key = OPENAI_COMPATIBLE_PROVIDER_KEY
  provider.baseURL = 'http://old.test/v1'
  provider.models = [model]

  try {
    await dispatch(ctx)
    controls.afterHistoryRead = async () => {
      data.session.reasoningEffort = 'none'
      await updateProvider(db.ctx, {
        providerId,
        baseURL: 'http://new.test/v1',
        models: [{
          ...model,
          inference: { temperature: 0.3 },
          outputTokens: 256,
          extraParameters: '{"prompt_cache_key":"{{cacheId}}","seed":42}',
        }],
      })
    }
    await dispatch(ctx)
    expect(calls).toMatchObject([
      { url: 'http://old.test/v1/chat/completions', body: { enable_thinking: true } },
      {
        url: 'http://new.test/v1/chat/completions',
        body: { enable_thinking: false, temperature: 0.3, max_tokens: 256, seed: 42 },
      },
    ])
    const [before, after] = calls.map(({ body }) => body)
    expect(before.prompt_cache_key).toBeString()
    expect(after.prompt_cache_key).toBe(before.prompt_cache_key)
    expect(after.messages).toEqual(before.messages)
  } finally {
    fetch.mockRestore()
  }
})

test('fails an unavailable override without using the composer model', async () => {
  const { ctx, models } = requestFixture({ modelId: fixedModel })
  models[1].available = false
  await expect(prepare(ctx, execution)).rejects.toMatchObject({
    data: {
      message: expect.stringContaining(
        'model override "gpt-5-mini" is unavailable',
      ),
    },
  })
})

test('trims whole historical tool exchanges and keeps the active exchange and approval note', async () => {
  const exchange = (id: string, text: string): ModelMessage[] => [
    { role: 'user', content: text },
    {
      role: 'assistant',
      content: [
        { type: 'tool-call', toolCallId: id, toolName: 'lookup', input: {} },
      ],
    },
    {
      role: 'tool',
      content: [
        {
          type: 'tool-result',
          toolCallId: id,
          toolName: 'lookup',
          output: { type: 'text', value: 'result' },
        },
      ],
    },
  ]
  const active = exchange('current-call', 'Latest input')
  const { messages: prepared } = await trimProviderHistory(
    [...exchange('old-call', 'old '.repeat(80)), ...active],
    { contextWindow: 32, messages: [], tools: {} },
    new Map([['current-call', 'Approved current work']]),
  )
  expect(prepared.slice(0, 3)).toEqual(active)
  expect(prepared[3]).toMatchObject({
    role: 'user',
    content: [
      { type: 'text', text: expect.stringContaining('Approved current work') },
    ],
  })
  expect(prepared).toHaveLength(4)
})
