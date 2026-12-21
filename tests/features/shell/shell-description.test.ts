import type { WorkspaceToolContext } from '@cv/convex/model/tool/context'
import { SHELL_DESCRIPTION_REQUIRED, shellApprovalPolicy } from '@cv/convex/model/tool/shellApproval'
import { createShellTool } from '@cv/convex/model/tool/shellTools'
import type { ShellToolOutput, ToolApprovals } from '@cv/core/types/tools'
import { streamText, type ToolSet } from 'ai'
import { MockLanguageModelV4 } from 'ai/test'
import { afterAll, beforeAll, describe, expect, mock, test } from 'bun:test'
import { startPathSidecar } from '~/tests/helpers/path-sidecar'

describe('shell approval descriptions', () => {
  let sidecar: Awaited<ReturnType<typeof startPathSidecar>>
  beforeAll(async () => {
    sidecar = await startPathSidecar()
  })
  afterAll(async () => {
    await sidecar.close()
  })

  async function run(
    command: string,
    description?: string | { description: string },
    approvals?: ToolApprovals,
    plan = false,
  ) {
    const context = {
      sessionId: 'session',
      ownerId: 'session',
      workspaceId: 'workspace',
      workspace: {
        workspaceId: 'workspace',
        path: sidecar.root,
        label: 'Fixture',
        sources: [{ id: 'root', path: sidecar.root, label: 'Fixture' }],
      },
      approvals: async () => approvals,
      isPlanMode: async () => plan,
    } as WorkspaceToolContext
    const shell = await createShellTool(context)
    const execute = mock(async (): Promise<ShellToolOutput> => ({
      jobId: 'job',
      status: 'done',
      exitCode: 0,
      term: 'executed',
      termOffset: 0,
      text: 'executed',
    }))
    const tools = { shell: { ...shell, execute } } as unknown as ToolSet
    const descriptionFields = typeof description === 'object'
      ? description
      : { desc: description }
    const model = new MockLanguageModelV4({
      doStream: async () => ({
        stream: new ReadableStream({
          start(controller) {
            controller.enqueue({ type: 'stream-start', warnings: [] })
            controller.enqueue({
              type: 'tool-call',
              toolName: 'shell',
              toolCallId: 'call',
              input: JSON.stringify({ cmd: command, ...descriptionFields }),
            })
            controller.enqueue({
              type: 'finish',
              finishReason: { unified: 'tool-calls', raw: undefined },
              usage: {
                inputTokens: {
                  total: 1,
                  noCache: 1,
                  cacheRead: 0,
                  cacheWrite: 0,
                },
                outputTokens: { total: 1, text: 1, reasoning: 0 },
              },
            })
            controller.close()
          },
        }),
      }),
    })
    const result = streamText({
      model,
      tools,
      toolApproval: shellApprovalPolicy(tools),
      prompt: 'Run the command.',
    })
    const parts = await Array.fromAsync(result.fullStream)
    return { parts, execute }
  }

  test.each([undefined, '', ' \n\t '])(
    'denies a sensitive command without a nonblank description: %s',
    async (description) => {
      const { parts, execute } = await run('cat fixture.key', description)
      expect(execute).not.toHaveBeenCalled()
      expect(parts).toContainEqual(
        expect.objectContaining({
          type: 'tool-approval-response',
          approved: false,
          reason: SHELL_DESCRIPTION_REQUIRED,
        }),
      )
      expect(parts).toContainEqual(
        expect.objectContaining({ type: 'tool-output-denied' }),
      )
    },
  )

  test.each([
    'Inspect the requested key',
    { description: 'Inspect the requested key' },
  ])(
    'requests user approval when a sensitive command is described: %j',
    async (description) => {
      const { parts, execute } = await run('cat fixture.key', description)
      expect(execute).not.toHaveBeenCalled()
      expect(parts).toContainEqual(
        expect.objectContaining({ type: 'tool-approval-request' }),
      )
      expect(parts.some((part) => part.type === 'tool-approval-response')).toBe(
        false,
      )
    },
  )

  test.each([undefined, 'Print the current directory'])(
    'executes safe commands regardless of description: %s',
    async (description) => {
      const { parts, execute } = await run('pwd', description)
      expect(execute).toHaveBeenCalledTimes(1)
      expect(parts.some((part) => part.type === 'tool-approval-request')).toBe(
        false,
      )
    },
  )

  test('does not require a description for a remembered command', async () => {
    const { execute } = await run('git push origin main', undefined, {
      shell: ['git push'],
    })
    expect(execute).toHaveBeenCalledTimes(1)
  })

  test('Plan mode still gates writes with an unrestricted default', async () => {
    const approvals = { mode: 'unrestricted' } as const
    const ordinary = await run('touch fixture.key', undefined, approvals)
    expect(ordinary.execute).toHaveBeenCalledTimes(1)
    const planned = await run('touch output.txt', undefined, approvals, true)
    expect(planned.execute).not.toHaveBeenCalled()
  })

  test('requires a description even for a read-only command accessing a sensitive path', async () => {
    const { parts, execute } = await run('cat fixture.key')
    expect(execute).not.toHaveBeenCalled()
    expect(parts).toContainEqual(
      expect.objectContaining({
        type: 'tool-approval-response',
        approved: false,
      }),
    )
  })

  test('denies undescribed Plan mode edits and unavailable sandbox launches', async () => {
    const planned = await run(
      'git push origin main',
      undefined,
      { shell: ['git push'] },
      true,
    )
    expect(planned.execute).not.toHaveBeenCalled()
    sidecar.setAvailable(false)
    try {
      const unavailable = await run('pwd')
      expect(unavailable.execute).not.toHaveBeenCalled()
      expect(unavailable.parts).toContainEqual(
        expect.objectContaining({
          type: 'tool-approval-response',
          approved: false,
        }),
      )
    } finally {
      sidecar.setAvailable(true)
    }
  })
})
