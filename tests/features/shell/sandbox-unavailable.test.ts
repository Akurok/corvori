import type { WorkspaceToolContext } from '@cv/convex/model/tool/context'
import { createShellTool } from '@cv/convex/model/tool/shellTools'
import { MIXED_PIPELINE_VERSION } from '@cv/core/shell/job-protocol'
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

const nativeCapability = {
  platform: 'win32',
  automaticShellExecution: true,
  mixedPipelineVersion: MIXED_PIPELINE_VERSION,
}

test.each([
  { reason: 'native cmd.exe', prefixes: ['tool query'] },
  { reason: 'older sidecar', mixedPipelineVersion: undefined },
  { reason: 'unknown protocol version', mixedPipelineVersion: 999 },
  { reason: 'PowerShell', shell: 'pwsh.exe' },
  { reason: 'Docker fallback', backend: 'docker' },
  { reason: 'Plan mode', plan: true },
  { reason: 'interactive shells', interactive: true },
])('negotiates stage-specific permissions with $reason', async (entry) => {
  const {
    prefixes,
    reason: _reason,
    shell = 'cmd.exe',
    plan,
    interactive,
    ...capability
  } = entry
  const fetch = spyOn(globalThis, 'fetch')
    .mockResolvedValueOnce(Response.json({
      shell,
      sandbox: {
        ...nativeCapability,
        ...capability,
      },
    }))
    .mockResolvedValueOnce(
      new Response('Fixture launch stopped', { status: 409 }),
    )

  try {
    const tool = await createShellTool({
      ...workspace,
      approvals: async () => ({ shell: ['tool query', 'unrelated'] }),
      isPlanMode: async () => !!plan,
      allowInteractiveShells: interactive,
    })
    const output = tool.execute!({ command: 'tool query | head' }, execution)
    await expect(Array.fromAsync(output as AsyncIterable<unknown>)).rejects
      .toThrow()

    const [url, options] = fetch.mock.calls[1]!
    expect(String(url)).toEndWith('/shell/sandbox/start')
    const body = JSON.parse(String(options?.body))
    expect(body.mixedPipelinePrefixes).toEqual(prefixes)
    expect(body.readOnlyWorkspace).toBe(plan ? true : undefined)
  } finally {
    fetch.mockRestore()
  }
})
