import type { WorkspaceToolContext } from '@cv/convex/model/tool/context'
import { createShellTool } from '@cv/convex/model/tool/shellTools'
import { expect, mock, spyOn, test } from 'bun:test'

const sessionId = 'session' as WorkspaceToolContext['sessionId']
const workspace: WorkspaceToolContext = {
  sessionId,
  ownerId: sessionId,
  workspaceId: 'workspace',
  workspace: {
    workspaceId: 'workspace',
    path: '/fixture',
    label: 'Fixture',
    sources: [{ id: 'primary', path: '/fixture', label: 'Fixture' }],
  },
  findShell: async () => null,
}
const input = { command: 'git status --short' }
const execution = {
  toolCallId: 'git-status',
  messages: [],
  context: undefined as never,
}

test('an unavailable filesystem sandbox blocks workspace shell execution', async () => {
  const fetch = spyOn(globalThis, 'fetch')
    .mockRejectedValue(new Error('Unexpected sidecar request'))
    .mockResolvedValueOnce(
      Response.json({
        sandbox: { platform: 'win32', automaticShellExecution: false },
      }),
    )
  const manuallyApproved = mock(async () => true)
  try {
    const shell = await createShellTool({ ...workspace, manuallyApproved })
    const output = shell.execute!(input, execution)
    await expect(
      Array.fromAsync(output as AsyncIterable<unknown>),
    ).rejects.toThrow('The workspace filesystem sandbox is unavailable')
    expect(fetch).toHaveBeenCalledTimes(1)
    expect(manuallyApproved).not.toHaveBeenCalled()
  } finally {
    fetch.mockRestore()
  }
})

test('a pending host launch approval cannot carry over into Plan mode', async () => {
  const fetch = spyOn(globalThis, 'fetch')
    .mockRejectedValue(new Error('Unexpected sidecar request'))
    .mockResolvedValueOnce(
      Response.json({
        sandbox: { platform: 'win32', automaticShellExecution: true },
      }),
    )
    .mockResolvedValueOnce(Response.json({ ready: false }))
  let planMode = false
  const manuallyApproved = mock(async () => true)
  try {
    const shell = await createShellTool({
      ...workspace,
      manuallyApproved,
      isPlanMode: async () => planMode,
    })
    expect(typeof shell.needsApproval).toBe('function')
    if (typeof shell.needsApproval !== 'function') return
    expect(await shell.needsApproval(input, execution)).toBe(true)
    planMode = true
    const output = shell.execute!(input, execution)
    await expect(
      Array.fromAsync(output as AsyncIterable<unknown>),
    ).rejects.toThrow('Plan mode requires a read-only workspace sandbox')
    expect(fetch).toHaveBeenCalledTimes(2)
    expect(manuallyApproved).not.toHaveBeenCalled()
  } finally {
    fetch.mockRestore()
  }
})
