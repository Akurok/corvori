import { toPlanBlock } from '@cv/convex/lib/workspace'
import { createPlanLinkPart } from '@cv/convex/model/plans'
import { prefixSenderName } from '@cv/convex/model/stream/history'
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
