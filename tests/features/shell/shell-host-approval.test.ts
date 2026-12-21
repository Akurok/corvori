import { safeValidateTypes } from '@ai-sdk/provider-utils'
import { agentApprovalGrant } from '@cv/convex/lib/tool/agentApproval'
import { exactShellKey, hostSessionGrant, type ShellHostReview } from '@cv/convex/lib/tool/shellHostApproval'
import type { WorkspaceToolContext } from '@cv/convex/model/tool/context'
import { createShellTool } from '@cv/convex/model/tool/shellTools'
import { rankShellDenials, type ShellDenial } from '@cv/core/shell/diagnostics'
import type { ToolApprovals } from '@cv/core/types/tools'
import { expect, spyOn, test } from 'bun:test'

const shell = '/bin/bash'
const request = (cmd: string) => ({
  cmd,
  cwd: '/fixture',
  desc: 'Check the fixture',
  escalate: true as const,
})

test('ranks network and meaningful file denials ahead of runtime probes', () => {
  const file = (operation: string, target: string): ShellDenial => ({
    access: 'filesystem',
    operation,
    target,
  })
  const dyld = file('file-read-data', '/System/Library/dyld')
  const tty = file('file-write-data', '/dev/tty')
  const locale = file('file-read-data', '/usr/share/locale/UTF-8/LC_CTYPE')
  const read = file('file-read-data', '/Users/example/workspace/input')
  const write = file('file-write-create', '/Users/example/workspace/output')
  const network: ShellDenial = {
    access: 'network',
    operation: 'network-outbound',
    target: 'remote:*:443',
  }
  const denials = [dyld, tty, locale, read, write, network]
  expect(rankShellDenials(denials)).toEqual([network, write, read, dyld, tty, locale])
  expect(denials[0]).toBe(dyld)
})

test.each([
  ['gh pr view 123', ['gh pr']],
  ['git fetch && bun run build', ['git fetch', 'bun run build']],
  ['npm view react | head', ['npm view', 'head']],
  ['head | head', ['head']],
] as const)('offers independent literal prefixes for %s', async (command, patterns) => {
  const exactKey = await exactShellKey(command, shell)
  expect(
    hostSessionGrant(request(command), {
      shell,
      exactKey,
      cwd: '/fixture',
      workspace: '[]',
      key: 'host-review',
    }, {}, 'normal'),
  )
    .toMatchObject({ list: 'shell', patterns })
})

test.each([
  'git -C docs fetch',
  'git status && printf done > report',
  'printf "%s" "$(git status)"',
])('falls back to the exact command when prefixes cannot cover %s', async (command) => {
  const exactKey = await exactShellKey(command, shell)
  expect(
    hostSessionGrant(request(command), {
      shell,
      exactKey,
      cwd: '/fixture',
      workspace: '[]',
      key: 'host-review',
    }, {}, 'normal'),
  )
    .toEqual({ list: 'shellExact', additions: [exactKey], command })
})

test('host grants deduplicate at the recorded scope', async () => {
  const cmd = 'npm view react | head'
  const exactKey = await exactShellKey(cmd, shell)
  const approvals = { shell: ['npm view'] }
  expect(
    hostSessionGrant(request(cmd), {
      shell,
      exactKey,
      cwd: '/fixture',
      workspace: '[]',
      key: 'host-review',
    }, approvals, 'normal'),
  )
    .toMatchObject({ list: 'shell', patterns: ['npm view', 'head'], additions: ['head'] })
})

const sessionId = 'chat' as WorkspaceToolContext['sessionId']
const workspace = {
  sessionId,
  ownerId: sessionId,
  workspaceId: 'workspace',
  workspace: {
    workspaceId: 'workspace',
    path: '/fixture',
    label: 'Fixture',
    sources: [{ id: 'primary', path: '/fixture', label: 'Fixture' }],
  },
  findShell: async () => ({
    jobId: 'original',
    number: 1,
    command: '',
    toolCallId: 'first',
  }),
} satisfies WorkspaceToolContext

type Launch = { path: string; body: Record<string, unknown> }

function mockSidecar(selectedShell: string, launches: Launch[]) {
  const fake: typeof fetch = Object.assign(async (
    url: Parameters<typeof fetch>[0],
    init?: Parameters<typeof fetch>[1],
  ) => {
    const path = new URL(String(url)).pathname
    if (path === '/shell/info') {
      return Response.json({
        shell,
        selectedShell,
        sandbox: { platform: 'linux', availability: { status: 'available' } },
      })
    }
    if (path === '/shell/sandbox/check') return Response.json({ ready: true })
    const body = JSON.parse(String(init?.body))
    launches.push({ path, body })
    if (path === '/shell/host/review') {
      return Response.json({ cwd: '/fixture', shell: selectedShell, key: 'host-review' })
    }
    return Response.json({ jobId: 'job', mode: 'pipe' })
  }, { preconnect: fetch.preconnect })
  return spyOn(globalThis, 'fetch').mockImplementation(fake)
}

test('shell accepts only omission or an explicit escalation', async () => {
  const tool = await createShellTool({ ...workspace, workspace: undefined })
  const validate = async (input: object) => {
    const value = { cmd: 'pwd', ...input }
    const result = await safeValidateTypes({ schema: tool.inputSchema, value })
    return result.success
  }
  expect(await validate({})).toBe(true)
  expect(await validate({ escalate: true })).toBe(true)
  expect(await validate({ escalate: false })).toBe(false)
  expect(await validate({ escalate: 'true' })).toBe(false)
  expect(await validate({ sandbox: false })).toBe(false)
  expect(await validate({ sandbox: true, escalate: true })).toBe(false)
})

const exactCommand = 'printf ready > report'

test.each([
  { reason: 'exact match', cmd: exactCommand, host: true },
  { reason: 'different shell', cmd: exactCommand, selectedShell: '/bin/zsh' },
  { reason: 'different text', cmd: exactCommand + ' ' },
  { reason: 'one stage of the command', cmd: 'printf ready' },
  { reason: 'plan mode', cmd: exactCommand, plan: true },
  {
    reason: 'full access in plan mode',
    cmd: exactCommand,
    plan: true,
    full: true,
  },
] as const)('selects the launch endpoint for $reason', async (entry) => {
  const launches: Launch[] = []
  const selectedShell = ('selectedShell' in entry && entry.selectedShell) || shell
  const fetch = mockSidecar(selectedShell, launches)
  try {
    const approvals: ToolApprovals = {
      shellExact: [await exactShellKey(exactCommand, shell)],
    }
    if ('full' in entry) approvals.mode = 'unrestricted'
    const plan = Boolean('plan' in entry && entry.plan)
    const host = Boolean('host' in entry && entry.host)
    const tool = await createShellTool({
      ...workspace,
      shell: selectedShell,
      approvals: async () => approvals,
      isPlanMode: async () => plan,
    })
    for (const sandbox of [undefined, true]) {
      const output = tool.execute!({ cmd: entry.cmd, wait: 0, sandbox }, execution)
      await Array.fromAsync(output as AsyncIterable<unknown>)
    }
    expect(launches).toMatchObject([
      {
        path: host ? '/shell/start' : '/shell/sandbox/start',
        body: { command: entry.cmd },
      },
      { path: '/shell/sandbox/start' },
    ])
    expect(launches[0]?.body.readOnlyWorkspace).toBe(plan && !host ? true : undefined)
    expect(launches[0]?.body.mixedPipelinePrefixes).toBeUndefined()
  } finally {
    fetch.mockRestore()
  }
})

const execution = {
  toolCallId: 'host-request',
  messages: [],
  context: undefined as never,
}

test('a new host request needs explicit approval even with full access or saved grants', async () => {
  const launches: Launch[] = []
  const fetch = mockSidecar(shell, launches)
  const reviews = new Map<string, ShellHostReview>()
  const input = { ...request(exactCommand), wait: 0 }
  let approved = false
  let spent = false
  let plan = false
  const tool = await createShellTool({
    ...workspace,
    shellHostReviews: reviews,
    isPlanMode: async () => plan,
    approvals: async () => ({ mode: 'unrestricted' }),
    pathPolicy: async call => {
      const match = call?.id === execution.toolCallId
        && JSON.stringify(call.input) === JSON.stringify(input)
      return {
        manuallyApproved: match && approved,
        shellHostReview: match ? reviews.get(call.id) : undefined,
      }
    },
    claimHostShell: async () => {
      if (spent) return false
      spent = true
      return true
    },
  })
  const execute = (args = input) =>
    Array.fromAsync(tool.execute!(args, execution) as AsyncIterable<unknown>)
  try {
    if (typeof tool.needsApproval !== 'function') throw new Error('Missing approval gate')
    expect(await tool.needsApproval(input, execution)).toBe(true)
    await expect(execute()).rejects.toThrow('requires approval')
    approved = true
    await expect(execute({ ...input, cwd: '/fixture/sub' })).rejects.toThrow(
      'requires approval',
    )
    await expect(execute({ ...input, desc: 'Different reason' })).rejects.toThrow(
      'requires approval',
    )
    plan = true
    await expect(execute()).rejects.toThrow('unavailable in this mode')
    plan = false
    expect(launches.map(({ path }) => path)).toEqual(['/shell/host/review'])
    await execute()
    await expect(execute()).rejects.toThrow('has expired')
    expect(launches).toMatchObject([
      { path: '/shell/host/review', body: { command: exactCommand } },
      {
        path: '/shell/start',
        body: { cwd: '/fixture', command: exactCommand, hostReview: 'host-review' },
      },
    ])
  } finally {
    fetch.mockRestore()
  }
})

test('host requests require a reason before review', async () => {
  const launches: Launch[] = []
  const fetch = mockSidecar(shell, launches)
  try {
    const tool = await createShellTool(workspace)
    if (typeof tool.needsApproval !== 'function') throw new Error('Missing approval gate')
    await expect(tool.needsApproval({ ...request('pwd'), desc: ' ' }, execution))
      .rejects.toThrow('Use desc to explain')
    expect(launches).toEqual([])
    expect(agentApprovalGrant({ toolName: 'shell', input: request('pwd'), hold: 'host' }))
      .toBeUndefined()
  } finally {
    fetch.mockRestore()
  }
})
