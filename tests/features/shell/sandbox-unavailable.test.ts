import type { WorkspaceToolContext } from '@cv/convex/model/tool/context'
import { reviewSandboxLaunch } from '@cv/convex/model/tool/shellLaunchPolicy'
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
const input = { cmd: 'git status --short' }
const execution = {
  toolCallId: 'git-status',
  messages: [],
  context: undefined as never,
}

test('requires a resolved directory and sensitive paths from the sidecar review', async () => {
  const fetch = spyOn(globalThis, 'fetch').mockResolvedValueOnce(
    Response.json({ ready: true }),
  )
  try {
    await expect(reviewSandboxLaunch(input, workspace))
      .rejects.toThrow('incomplete shell access review')
  } finally {
    fetch.mockRestore()
  }
})

test('an unavailable filesystem sandbox blocks workspace shell execution', async () => {
  const fetch = spyOn(globalThis, 'fetch')
    .mockRejectedValue(new Error('Unexpected sidecar request'))
    .mockResolvedValueOnce(
      Response.json({
        sandbox: {
          platform: 'win32',
          availability: { status: 'unavailable', detail: 'fixture' },
        },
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

test.each(['unavailable', 'unsupported'] as const)(
  'distinguishes confirmed lack of support from startup failure (%s)',
  async (status) => {
    const fetch = spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(Response.json({
        sandbox: { platform: 'win32', availability: { status, detail: 'fixture' } },
      }))
      .mockResolvedValueOnce(Response.json({ jobId: 'fixture', mode: 'pipe' }))
    try {
      const tool = await createShellTool(workspace)
      const output = tool.execute!({ ...input, wait: 0 }, execution)
      const result = Array.fromAsync(output as AsyncIterable<unknown>)
      if (status === 'unsupported') {
        await result
        expect(String(fetch.mock.calls[1]?.[0])).toEndWith('/shell/start')
        expect(fetch).toHaveBeenCalledTimes(2)
      } else {
        await expect(result).rejects.toThrow(
          'The workspace filesystem sandbox is unavailable',
        )
        expect(fetch).toHaveBeenCalledTimes(1)
      }
    } finally {
      fetch.mockRestore()
    }
  },
)

const nativeCapability = {
  platform: 'win32',
  availability: { status: 'available' },
  mixedPipelineVersion: MIXED_PIPELINE_VERSION,
}

test.each([
  { reason: 'native cmd.exe', prefixes: ['tool query'] },
  { reason: 'older sidecar', mixedPipelineVersion: undefined },
  { reason: 'unknown protocol version', mixedPipelineVersion: 999 },
  { reason: 'PowerShell', shell: 'pwsh.exe' },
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
    const output = tool.execute!({ cmd: 'tool query | head' }, execution)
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
