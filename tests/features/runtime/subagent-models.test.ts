/// <reference types="bun-types" />
import type { Doc } from '@cv/convex/_generated/dataModel'
import { effectiveAgentSelection } from '@cv/convex/model/agent/modelOverride'
import { _suspendStep } from '@cv/convex/model/stream/subagents'
import { resolveSubagentModel } from '@cv/convex/model/subagent/models'
import { modelReference } from '@cv/core/model-reference'
import type { AgentSubagentOverride, ModelReasoning } from '@cv/core/types'
import { describe, expect, test } from 'bun:test'
import { fakeCtx } from '~/tests/setup/subagents'

const owner = 'user_1'
const explorer = { _id: 'explore', ownerId: owner, name: 'Explore' }
const reviewer = { _id: 'review', ownerId: owner, name: 'Review' }
const session = {
  _id: 'session',
  ownerId: owner,
  model: { id: 'parent-model' },
  reasoningEffort: 'high',
}
const task = (name: string) => ({
  type: 'tool-task',
  toolCallId: name,
  state: 'input-available',
  input: { agent_name: name, title: 'Inspect code', prompt: 'Inspect the code' },
})

function setup(
  overrides: AgentSubagentOverride[] = [],
  reasoning: ModelReasoning = { type: 'effort', efforts: ['low', 'high'] },
) {
  const parent = {
    _id: 'parent',
    ownerId: owner,
    name: 'Parent',
    tools: ['task'],
    subAgents: { mode: 'deny', agentIds: [], overrides },
  }
  const provider = {
    _id: 'provider',
    ownerId: owner,
    key: 'openai',
    enabled: true,
    models: [
      { id: 'fast', label: 'Fast', contextWindow: 32768, reasoning },
      {
        id: 'capable',
        available: true,
        reasoning: { type: 'effort', efforts: ['low', 'high'] },
      },
    ],
  }
  const fixture = fakeCtx({
    docs: [
      parent,
      explorer,
      reviewer,
      session,
      {
        _id: 'stream',
        sessionId: session._id,
        agentId: parent._id,
        invokedBy: owner,
        state: {
          phase: 'streaming',
          processingMessageId: 'message',
          processingContentId: 'content',
        },
        command: { kind: 'invoke' },
      },
      { _id: 'message', selectedVersion: 1 },
      {
        _id: 'content',
        segmentIndex: 0,
        version: 1,
        parts: [task('Explore'), task('Review')],
      },
    ],
    agents: [parent, explorer, reviewer],
    modelProviders: [provider],
  })
  return { ...fixture, parent, provider }
}

async function resolve(
  fixture: ReturnType<typeof setup>,
  parent: unknown = fixture.parent,
  agent: unknown = explorer,
) {
  return resolveSubagentModel(fixture.ctx, {
    parent: parent as unknown as Doc<'agents'>,
    session: session as Doc<'sessions'>,
    agent: agent as Doc<'agents'>,
  })
}

describe('subagent model resolution', () => {
  test('preserves legacy model and reasoning inheritance', async () => {
    const result = await resolve(setup())
    expect(result.settings).toEqual({
      model: session.model,
      reasoningEffort: 'high',
    })
  })

  test('supports independent overrides and uses model metadata', async () => {
    const modelOnly = await resolve(
      setup([{ agentId: 'explore', modelId: 'fast' }]),
    )
    expect(modelOnly.settings).toMatchObject({
      model: {
        id: modelReference('provider', 'fast'),
        label: 'Fast',
        contextWindow: 32768,
      },
      reasoningEffort: 'high',
    })
    const reasoningOnly = await resolve(
      setup([{ agentId: 'explore', reasoningEffort: 'low' }]),
    )
    expect(reasoningOnly.settings).toEqual({
      model: session.model,
      reasoningEffort: 'low',
    })
  })

  test('different parents can configure the same subagent differently', async () => {
    const fixture = setup([
      { agentId: 'explore', modelId: 'fast', reasoningEffort: 'low' },
    ])
    const other = {
      ...fixture.parent,
      subAgents: {
        ...fixture.parent.subAgents,
        overrides: [{ agentId: 'explore', modelId: 'capable' }],
      },
    }
    expect((await resolve(fixture)).settings?.model?.id).toBe(
      modelReference('provider', 'fast'),
    )
    expect((await resolve(fixture, other)).settings?.model?.id).toBe(
      modelReference('provider', 'capable'),
    )
    expect(session.model.id).toBe('parent-model')
  })

  test.each([
    { reasoning: { type: 'effort', efforts: ['low'] }, expected: 'auto' },
    {
      reasoning: { type: 'binary', parameter: 'enable_thinking' },
      expected: 'auto',
    },
    { reasoning: { type: 'none' }, expected: 'none' },
  ] as const)(
    'normalizes inherited reasoning for $reasoning.type models',
    async ({ reasoning, expected }) => {
      const fixture = setup(
        [{ agentId: 'explore', modelId: 'fast' }],
        reasoning as ModelReasoning,
      )
      expect((await resolve(fixture)).settings?.reasoningEffort).toBe(expected)
    },
  )

  test('explicit None remains off for a binary model', async () => {
    const fixture = setup(
      [{ agentId: 'explore', modelId: 'fast', reasoningEffort: 'none' }],
      { type: 'binary', parameter: 'enable_thinking' },
    )
    expect((await resolve(fixture)).settings?.reasoningEffort).toBe('none')
  })

  test('uses the child’s own model and reasoning ahead of the parent’s choices', async () => {
    const fixture = setup([
      { agentId: 'explore', modelId: 'removed', reasoningEffort: 'low' },
    ])
    const modelId = modelReference('provider', 'capable')
    const child = {
      ...explorer,
      modelOverride: { modelId, reasoningEffort: 'none' as const },
    }
    const result = await resolve(fixture, fixture.parent, child)
    expect(result.settings).toEqual({
      model: { id: 'removed' },
      reasoningEffort: 'low',
    })
    expect(
      effectiveAgentSelection(result.settings!, child.modelOverride),
    ).toEqual({
      modelId,
      reasoningEffort: 'none',
    })
    expect(
      effectiveAgentSelection(result.settings!, { modelId }).reasoningEffort,
    ).toBe('low')

    fixture.provider.models[1].available = false
    expect((await resolve(fixture, fixture.parent, child)).error).toContain(
      'Choose an available model in the agent',
    )
  })

  test('inherits the effective parent model and reasoning at spawn', async () => {
    const fixture = setup()
    const modelId = modelReference('provider', 'capable')
    const parent = {
      ...fixture.parent,
      modelOverride: { modelId, reasoningEffort: 'low' },
    }
    expect((await resolve(fixture, parent)).settings).toMatchObject({
      model: { id: modelId },
      reasoningEffort: 'low',
    })
  })
})

describe('spawning configured subagents', () => {
  test('stores independent selections on new child sessions', async () => {
    const fixture = setup([
      { agentId: 'explore', modelId: 'fast', reasoningEffort: 'low' },
      { agentId: 'review', modelId: 'capable' },
    ])
    expect(
      await _suspendStep(fixture.ctx, {
        generation: 0,
        streamId: 'stream' as never,
      }),
    ).toBe('continue')
    const children = fixture.inserts.filter(
      (entry) => entry.table === 'sessions',
    )
    expect(
      children.map(({ fields }) => [
        fields.activeAgentId,
        fields.model,
        fields.reasoningEffort,
      ]),
    ).toMatchObject([
      ['explore', { id: modelReference('provider', 'fast') }, 'low'],
      ['review', { id: modelReference('provider', 'capable') }, 'high'],
    ])
    expect(fixture.byId.get('session')?.model).toEqual(session.model)
    fixture.parent.subAgents.overrides = []
    expect(children[0].fields).toMatchObject({
      model: { id: modelReference('provider', 'fast') },
      reasoningEffort: 'low',
    })
  })

  test.each(['removed', 'disabled', 'foreign'] as const)(
    'reports a %s model without blocking valid tasks',
    async (unavailable) => {
      const fixture = setup([
        {
          agentId: 'explore',
          modelId: unavailable === 'removed' ? 'removed' : 'fast',
        },
      ])
      if (unavailable === 'disabled') fixture.provider.enabled = false
      if (unavailable === 'foreign') fixture.provider.ownerId = 'other-user'
      expect(
        await _suspendStep(fixture.ctx, {
          generation: 0,
          streamId: 'stream' as never,
        }),
      ).toBe('continue')
      const children = fixture.inserts.filter(
        (entry) => entry.table === 'sessions',
      )
      expect(children).toHaveLength(1)
      expect(children[0].fields.activeAgentId).toBe('review')
      expect(fixture.byId.get('content')?.parts).toMatchObject([
        {
          state: 'output-error',
          errorText: expect.stringContaining(
            'Cannot spawn sub-agent "Explore"',
          ),
        },
        { state: 'output-available' },
      ])
    },
  )
})
