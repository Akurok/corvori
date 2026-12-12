import { toPlanBlock } from '@cv/convex/lib/workspace'
import { applyPlanModeTransition } from '@cv/convex/model/chat'
import { createPlanLinkPart } from '@cv/convex/model/plans'
import { prefixSenderName } from '@cv/convex/model/stream/history'
import { createEnterPlanModeTool, createExitPlanModeTool } from '@cv/convex/model/tool/plan'
import { describe, expect, test } from 'bun:test'

describe('plan-link parts', () => {
  test('snapshots content and status', () => {
    expect(createPlanLinkPart({ content: '# Plan', status: 'draft' })).toEqual({
      type: 'plan-link',
      snapshot: { content: '# Plan', status: 'draft' },
    })
  })

  test('renders as a plan block', () => {
    const block = toPlanBlock({ content: '# Plan\n- step', status: 'approved' })

    expect(block).toStartWith('<plan status="approved">')
    expect(block).toContain('# Plan\n- step')
    expect(block).toEndWith('</plan>')
  })

  test('sender-name prefixing skips plan blocks', () => {
    const message = {
      id: 'm1',
      role: 'user' as const,
      parts: [
        {
          type: 'text' as const,
          text: toPlanBlock({ content: '# Plan', status: 'draft' }),
        },
        { type: 'text' as const, text: 'hello' },
      ],
    }
    const stored = {
      sender: { type: 'user' },
      senderName: 'Null',
    } as never
    const agent = { shareUserDisplayNames: true } as never

    const parts = prefixSenderName(message, stored, agent)

    expect(parts[0]).toMatchObject({ text: message.parts[0].text })
    expect(parts[1]).toMatchObject({ text: 'Null: hello' })
  })
})

describe('plan mode transitions', () => {
  function transitionCtx(
    plan: Record<string, unknown> | null,
    command: Record<string, unknown> = { kind: 'invoke' },
  ) {
    const patches: Array<{ id: string; patch: Record<string, unknown> }> = []
    const ctx = {
      db: {
        get: async () => ({ _id: 'stream_1', command }),
        query: () => ({
          withIndex: () => ({ unique: async () => plan }),
        }),
        patch: async (id: string, patch: Record<string, unknown>) => {
          patches.push({ id, patch })
        },
      },
    } as never
    return { ctx, patches }
  }

  const stream = { _id: 'stream_1', sessionId: 'session_1' } as never

  test('approving exit_plan_mode locks the plan and restores normal mode', async () => {
    const { ctx, patches } = transitionCtx({ _id: 'plan_1', status: 'draft' })

    await applyPlanModeTransition(ctx, stream, 'exit_plan_mode')

    expect(patches).toEqual([
      { id: 'plan_1', patch: { status: 'approved' } },
      {
        id: 'session_1',
        patch: { mode: undefined },
      },
      {
        id: 'stream_1',
        patch: { command: { kind: 'invoke', mode: undefined } },
      },
    ])
  })

  test('approving enter_plan_mode demotes the plan and enters plan mode', async () => {
    const { ctx, patches } = transitionCtx({
      _id: 'plan_1',
      status: 'approved',
    })

    await applyPlanModeTransition(ctx, stream, 'enter_plan_mode')

    expect(patches).toEqual([
      { id: 'plan_1', patch: { status: 'draft' } },
      {
        id: 'session_1',
        patch: { mode: 'plan' },
      },
      { id: 'stream_1', patch: { command: { kind: 'invoke', mode: 'plan' } } },
    ])
  })

  test('retry plan-mode transitions retain restoration data', async () => {
    const { ctx, patches } = transitionCtx(
      { _id: 'plan_1', status: 'approved' },
      { kind: 'retry', previousVersion: 2 },
    )
    await applyPlanModeTransition(ctx, stream, 'enter_plan_mode')
    expect(patches.at(-1)).toEqual({
      id: 'stream_1',
      patch: { command: { kind: 'retry', previousVersion: 2, mode: 'plan' } },
    })
  })

  test('one-shot compaction commands do not acquire plan-mode fields', async () => {
    const { ctx, patches } = transitionCtx(
      { _id: 'plan_1', status: 'approved' },
      { kind: 'compact' },
    )
    await applyPlanModeTransition(ctx, stream, 'enter_plan_mode')
    expect(patches.some(({ id }) => id === 'stream_1')).toBe(false)
  })

  test('other tools leave modes untouched', async () => {
    const { ctx, patches } = transitionCtx({ _id: 'plan_1', status: 'draft' })

    await applyPlanModeTransition(ctx, stream, 'shell')

    expect(patches).toEqual([])
  })
})

describe('plan mode transition tools', () => {
  const buildTools = async (queryResult: unknown) => {
    const context = {
      sessionId: 'session_1' as never,
      ctx: {
        runQuery: async () => queryResult,
        runMutation: async () => undefined,
      } as never,
    }
    return {
      enter_plan_mode: await createEnterPlanModeTool(context),
      exit_plan_mode: await createExitPlanModeTool(context),
    }
  }

  async function resolveNeedsApproval(tool: unknown): Promise<boolean> {
    const needsApproval = (tool as { needsApproval?: unknown }).needsApproval
    if (typeof needsApproval !== 'function') return Boolean(needsApproval)
    return (needsApproval as (input: unknown, options: unknown) => boolean)(
      {},
      {},
    )
  }

  test('enter_plan_mode asks approval when the session is not planning', async () => {
    const tools = await buildTools(null)

    expect(await resolveNeedsApproval(tools.enter_plan_mode)).toBe(true)
  })

  test('enter_plan_mode is a quiet no-op when plan mode is already active', async () => {
    const tools = await buildTools('plan')

    expect(await resolveNeedsApproval(tools.enter_plan_mode)).toBe(false)
  })

  test('enter_plan_mode reads the mode live, after approval flipped it', async () => {
    const tools = await buildTools('plan')

    const output = await tools.enter_plan_mode.execute?.({}, {} as never)
    expect(output).toContain('write_plan')
  })

  test('exit_plan_mode asks approval for a non-empty draft', async () => {
    const tools = await buildTools({ content: '# Plan', status: 'draft' })

    expect(await resolveNeedsApproval(tools.exit_plan_mode)).toBe(true)
  })

  test('exit_plan_mode skips approval and fails fast when no plan exists', async () => {
    const tools = await buildTools(null)

    expect(await resolveNeedsApproval(tools.exit_plan_mode)).toBe(false)

    expect(tools.exit_plan_mode.execute?.({}, {} as never)).rejects.toThrow(
      'write_plan',
    )
  })

  test('exit_plan_mode never re-prompts for an approved plan', async () => {
    const tools = await buildTools({
      content: '# The Plan',
      status: 'approved',
    })

    expect(await resolveNeedsApproval(tools.exit_plan_mode)).toBe(false)

    const output = await tools.exit_plan_mode.execute?.({}, {} as never)
    expect(output).toContain('# The Plan')
  })
})
