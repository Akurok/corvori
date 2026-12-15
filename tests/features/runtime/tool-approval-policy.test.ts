import { buildApprovalActions } from '@/lib/chat/tool-approval-policy'
import { approvalHold, toolRememberOption } from '@cv/convex/lib/tool/approvalPolicy'
import { describe, expect, test } from 'bun:test'

describe('approval choices', () => {
  test.each(['plan', 'analysis', 'forbidden'] as const)(
    'does not offer an ineffective session grant for a %s hold',
    (hold) => {
      const remembered = toolRememberOption({
        toolName: 'shell',
        input: { cmd: 'git push' },
        hold,
      })
      expect(remembered).toBeUndefined()
    },
  )

  test('keeps session grants when they can remove the hold', () => {
    const input = { cmd: 'git push' }
    for (const [hold, scope] of [[null, 'patterns'], ['paths', 'paths']] as const) {
      const remembered = toolRememberOption({ toolName: 'shell', input, hold })
      expect(remembered?.remember).toBe(scope)
    }
  })

  test('keeps the primary shortcuts independent of remembered choices', () => {
    expect(buildApprovalActions(true).map(({ label, shortcut }) => [label, shortcut]))
      .toEqual([['Allow', '1'], ['Decline', '2'], ['Stop turn', '3']])
    expect(buildApprovalActions(true, false).map(({ shortcut }) => shortcut))
      .toEqual(['1', '2'])
  })

  test('remembered mutations retain the plan hold without another session grant', () => {
    const input = { cmd: 'git branch new' }
    expect(toolRememberOption({
      toolName: 'shell',
      input,
      approvals: { shell: ['git branch'] },
      hold: null,
    })).toBeUndefined()
    expect(approvalHold('shell', input, 'plan')).toBe('plan')
  })

  test('runner prefix grants suppress redundant session approval choices', () => {
    const input = { cmd: 'bun run tests toolkits' }
    expect(toolRememberOption({
      toolName: 'shell',
      input,
      approvals: { shell: ['bun run'] },
      hold: null,
    })).toBeUndefined()
    expect(approvalHold('shell', input, 'plan')).toBe('plan')
  })

  test('file mutation requests only offer a remembered grant for resolved external paths', () => {
    for (const toolName of ['write_file', 'edit_file']) {
      const input = { path: 'src/file.ts' }
      for (const hold of [null, 'analysis'] as const) {
        expect(toolRememberOption({ toolName, input, hold })).toBeUndefined()
      }
      expect(toolRememberOption({ toolName, input, hold: 'paths' })?.remember)
        .toBe('paths')
    }
  })

  test.each([
    'nl -ba src/file.ts',
    'git branch -a && git tag --sort=-creatordate | head -20',
  ])(
    'does not put supported read-only commands on a plan hold: %s',
    (command) => {
      expect(approvalHold('shell', { cmd: command }, 'plan')).toBeNull()
      expect(approvalHold('shell', { cmd: command }, 'plan', 'paths')).toBe('paths')
      expect(approvalHold('shell', { cmd: command }, 'plan', 'forbidden')).toBe(
        'forbidden',
      )
    },
  )
})
