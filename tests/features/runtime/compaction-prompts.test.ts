/// <reference types="bun-types" />
import {
  createDefaultCompactionPrompts,
  createDefaultImpersonationPrompts,
} from '@cv/convex/model/defaults'
import {
  buildPrompts,
  buildSystemPrompt,
  resolveCompactionPrompts,
  resolveImpersonationPrompts,
} from '@cv/convex/model/prompt/prompts'
import {
  type PromptEvalResult,
  buildOperationMessages,
  buildProviderPrefix,
  createOperationPlan,
} from '@cv/convex/model/stream/operations'
import type { StreamContext } from '@cv/convex/model/stream/types'
import { evaluate } from '@cv/core/interpreter/evaluate'
import { createVariableStore } from '@cv/core/interpreter/store'
import type { JsonValue } from '@cv/core/interpreter/types'
import type { Prompt, PromptItem } from '@cv/core/types/prompts'
import { describe, expect, test } from 'bun:test'

function prompt(overrides: Partial<Prompt> & { id: string }): Prompt {
  return {
    name: 'Prompt',
    role: 'system',
    content: `${overrides.id} content.`,
    enabled: true,
    visible: false,
    starter: false,
    ...overrides,
  }
}

function data(
  operation: 'compact' | 'impersonate',
  own: PromptItem[],
  trailing: Prompt[],
  instructions?: string,
) {
  return {
    agent: {},
    session: {},
    settings: {},
    stream: {
      _id: 'stream',
      command: { kind: operation, instructions },
      state: { phase: 'streaming', processingMessageId: 'output' },
    },
    prompts: {
      own,
      library: [],
      compaction: trailing,
      impersonation: trailing,
    },
    output: { parts: [] },
    sessionCache: null,
  } as unknown as StreamContext
}

function render(
  items: PromptItem[],
  environment?: Record<string, JsonValue>,
): PromptEvalResult {
  const store = createVariableStore(environment)
  return {
    items: items.map((item) =>
      'type' in item || !item.enabled
        ? item
        : {
            ...item,
            content: evaluate(item.content, { user: 'Alice' }, store),
          },
    ),
    environment: store.toRecord(),
    dirty: store.isDirty(),
  }
}

const history = [
  {
    _id: 'message',
    role: 'user',
    sender: { type: 'user', id: 'user' },
    parts: [{ type: 'text', text: 'Hello' }],
  },
]
const ctx = { runQuery: async () => history } as never
const manifest = { names: [] }

async function renderRequest(input: StreamContext) {
  const plan = createOperationPlan(input, manifest)
  const base = render(plan.evalItems)
  const operation = render(
    plan.operationPrompts,
    base.environment as Record<string, JsonValue>,
  )
  const prefix = await buildProviderPrefix(ctx, input, base.items, {
    manifest,
    toolNames: manifest.names,
    replay: { wireDefinitions: [] },
  })
  return {
    ...prefix,
    messages: [
      ...prefix.messages,
      ...buildOperationMessages(operation.items, input.stream.command),
    ],
    environment: operation.environment,
  }
}

for (const operation of ['compact', 'impersonate'] as const) {
  describe(`${operation} appended prompts`, () => {
    test('keeps agent layout and appends enabled prompts in exact order before command instructions', async () => {
      const own = [
        prompt({ id: 'system' }),
        { type: 'message-history' } as const,
        prompt({ id: 'post', role: 'assistant' }),
        prompt({ id: 'starter', starter: true }),
      ]
      // Repeated IDs across scopes must not affect the positional boundary.
      const trailing = [
        prompt({ id: 'post', role: 'user', content: 'First' }),
        prompt({ id: 'off', enabled: false }),
        prompt({ id: 'last', content: 'Last' }),
      ]
      const input = data(operation, own, trailing, '  Extra instructions  ')
      const plan = createOperationPlan(input, manifest)
      expect(plan.evalItems).toEqual(own.slice(0, -1))
      expect(plan.operationPrompts).toEqual(trailing)
      expect(plan.snapshotPatch()).toMatchObject({
        tools: manifest,
      })
      const request = await renderRequest(input)
      expect(request.systemPrompt).toBe('system content.')
      expect(request.messages).toEqual([
        { role: 'user', content: [{ type: 'text', text: 'Hello' }] },
        { role: 'assistant', content: 'post content.' },
        { role: 'user', content: 'First' },
        { role: 'system', content: 'Last' },
        { role: 'user', content: 'Extra instructions' },
      ])
    })

    test('without history markers, operation prompts still follow history', async () => {
      const input = data(
        operation,
        [prompt({ id: 'base' }), prompt({ id: 'before', role: 'user' })],
        [prompt({ id: 'task' })],
      )
      const request = await renderRequest(input)
      expect(request.systemPrompt).toBe('base content.')
      expect(request.messages.map((message) => message.content)).toEqual([
        'before content.',
        [{ type: 'text', text: 'Hello' }],
        'task content.',
      ])
    })

    test('evaluates agent and operation variables sequentially, skipping disabled entries', async () => {
      const input = data(
        operation,
        [prompt({ id: 'agent', content: '{{setVar("value", "agent")}}' })],
        [
          prompt({
            id: 'first',
            content: '{{getVar("value")}} {{setVar("value", "operation")}}',
          }),
          prompt({
            id: 'disabled',
            enabled: false,
            content: '{{setVar("value", "wrong")}}',
          }),
          prompt({ id: 'second', content: '{{getVar("value")}}' }),
        ],
      )
      const request = await renderRequest(input)
      expect(String(request.messages.at(-2)?.content)).toContain('agent')
      expect(request.messages.at(-1)?.content).toBe('operation')
      expect(request.environment.value).toBe('operation')
    })

    test('an all-disabled override adds no operation prompts or defaults', async () => {
      const input = data(
        operation,
        [],
        [prompt({ id: 'off', enabled: false })],
        ' ',
      )
      const request = await renderRequest(input)
      expect(request.messages).toHaveLength(1)
      expect(request.systemPrompt).toBeUndefined()
    })

    test('empty configuration uses the marker-free defaults', async () => {
      const defaults =
        operation === 'compact'
          ? createDefaultCompactionPrompts()
          : createDefaultImpersonationPrompts()
      const resolve =
        operation === 'compact'
          ? resolveCompactionPrompts
          : resolveImpersonationPrompts
      expect(resolve([])).toEqual(defaults)
      expect(defaults.map((p) => p.role)).toEqual(['system', 'user'])
      expect(defaults.every((p) => !('type' in p))).toBe(true)
      const input = data(operation, [], [])
      const request = await renderRequest(input)
      expect(request.messages.map((m) => m.role)).toEqual([
        'user',
        'system',
        'user',
      ])
      expect(request.systemPrompt).toBeUndefined()
    })
  })
}

describe('system boundary marker', () => {
  test('demotes trailing system prompts to system-role messages', () => {
    const above = prompt({ id: 'above' })
    const below = prompt({ id: 'below' })

    const { systemPrompt, remainingPrompts } = buildSystemPrompt(
      [above, { type: 'system-boundary' }, below],
      (value) => value,
    )
    const messages = buildPrompts(remainingPrompts, [], (value) => value)

    expect(systemPrompt).toBe('above content.')
    expect(messages).toEqual([{ role: 'system', content: 'below content.' }])
  })

  test('a disabled prompt does not evict later system prompts', () => {
    const { systemPrompt, remainingPrompts } = buildSystemPrompt(
      [
        prompt({ id: 'first' }),
        prompt({ id: 'off', enabled: false }),
        prompt({ id: 'last' }),
      ],
      (value) => value,
    )

    expect(systemPrompt).toBe('first content.\nlast content.')
    expect(remainingPrompts).toHaveLength(0)
  })
})
