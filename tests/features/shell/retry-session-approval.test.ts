import { agentApprovalGrant } from '@cv/convex/lib/tool/agentApproval'
import { exactShellKey, retrySessionGrant } from '@cv/convex/lib/tool/shellRetryApproval'
import type { WorkspaceToolContext } from '@cv/convex/model/tool/context'
import { createShellTool } from '@cv/convex/model/tool/shellTools'
import { rankShellDenials, type ShellDenial } from '@cv/core/shell/retry'
import type { ToolApprovals } from '@cv/core/types/tools'
import type { StartShellJobInput } from '@cv/sidecar/shell/job-protocol'
import { ShellRetryAuthorization } from '@cv/sidecar/shell/sandbox/retry'
import { expect, spyOn, test } from 'bun:test'

const shell = '/bin/bash'
const request = (cmd: string) => ({
  cmd,
  cwd: '/fixture',
  desc: 'Check the fixture',
  retry: { jobId: '1' },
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
  expect(retrySessionGrant(request(command), { shell, exactKey }, {}, 'normal'))
    .toMatchObject({ list: 'shell', patterns })
})

test.each([
  'git -C docs fetch',
  'git status && printf done > report',
  'printf "%s" "$(git status)"',
])('falls back to the exact command when prefixes cannot cover %s', async (command) => {
  const exactKey = await exactShellKey(command, shell)
  expect(retrySessionGrant(request(command), { shell, exactKey }, {}, 'normal'))
    .toEqual({ list: 'shellExact', additions: [exactKey], command })
})

test('retry grants deduplicate at the recorded scope', async () => {
  const cmd = 'npm view react | head'
  const exactKey = await exactShellKey(cmd, shell)
  const approvals = { shell: ['npm view'] }
  expect(retrySessionGrant(request(cmd), { shell, exactKey }, approvals, 'normal'))
    .toMatchObject({ list: 'shell', patterns: ['npm view', 'head'], additions: ['head'] })
})

test('stage retries remember only the verified prefix for the session or agent', async () => {
  const command = 'curl https://example.com | head -10'
  const stage = {
    command: 'curl https://example.com ',
    index: 0,
    operator: '|' as const,
    exitCode: 6,
  }
  const review = { shell, exactKey: await exactShellKey(command, shell), stage }
  const input = request(command)
  expect(retrySessionGrant(input, review, {}, 'normal'))
    .toEqual({ list: 'shell', additions: ['curl'], patterns: ['curl'] })
  expect(
    agentApprovalGrant({ toolName: 'shell', input, hold: 'retry', retryReview: review }),
  )
    .toEqual({ list: 'shell', values: ['curl'], allowlist: ['curl'] })
  expect(
    retrySessionGrant(input, { ...review, stage: { ...stage, index: 1 } }, {}, 'normal'),
  )
    .toBeUndefined()
})

test('an unrepresentable stage cannot save an exact grant for the entire pipeline', async () => {
  const stage = {
    command: 'git -C docs fetch ',
    index: 0,
    operator: '|' as const,
    exitCode: 1,
  }
  const cmd = stage.command + '| tail'
  const review = { shell, exactKey: await exactShellKey(cmd, shell), stage }
  expect(retrySessionGrant(request(cmd), review, {}, 'normal')).toBeUndefined()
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
        sandbox: { platform: 'linux', automaticShellExecution: true },
      })
    }
    if (path === '/shell/sandbox/check') return Response.json({ ready: true })
    const body = JSON.parse(String(init?.body))
    launches.push({ path, body })
    return Response.json({ jobId: 'job', mode: 'pipe' })
  }, { preconnect: fetch.preconnect })
  return spyOn(globalThis, 'fetch').mockImplementation(fake)
}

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
    host: true,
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
    const output = tool.execute!({ cmd: entry.cmd, wait: 0 }, execution)
    await Array.fromAsync(output as AsyncIterable<unknown>)
    expect(launches).toMatchObject([{
      path: host ? '/shell/start' : '/shell/sandbox/start',
      body: { command: entry.cmd },
    }])
    expect(launches[0]?.body.readOnlyWorkspace).toBe(plan && !host ? true : undefined)
    expect(launches[0]?.body.mixedPipelinePrefixes).toBeUndefined()
  } finally {
    fetch.mockRestore()
  }
})

const execution = {
  toolCallId: 'retry-or-fresh',
  messages: [],
  context: undefined as never,
}

test('a retry still uses the original job check after an exact grant is saved', async () => {
  const launches: Launch[] = []
  const fetch = mockSidecar(shell, launches)
  try {
    const tool = await createShellTool({
      ...workspace,
      approvals: async () => ({ shellExact: [await exactShellKey(exactCommand, shell)] }),
    })
    const input = { ...request(exactCommand), wait: 0 }
    if (typeof tool.needsApproval !== 'function') throw new Error('Missing approval gate')
    expect(await tool.needsApproval(input, execution)).toBe(true)
    await Array.fromAsync(tool.execute!(input, execution) as AsyncIterable<unknown>)
    expect(launches.map(({ path }) => path)).toEqual([
      '/shell/retry/check',
      '/shell/sandbox/start',
    ])
    for (const launch of launches) {
      expect(launch.body.retry).toEqual({ jobId: 'original' })
    }
  } finally {
    fetch.mockRestore()
  }
})

test('retry approval reports specifically which required field is missing', async () => {
  const launches: Launch[] = []
  const fetch = mockSidecar(shell, launches)
  try {
    const tool = await createShellTool(workspace)
    if (typeof tool.needsApproval !== 'function') throw new Error('Missing approval gate')
    const base = { cmd: 'npm install', retry: { jobId: '1' } }

    await expect(tool.needsApproval(base, execution)).rejects.toThrow(
      'requires cwd (the original working directory) and desc',
    )
    await expect(
      tool.needsApproval({ ...base, desc: 'Install dependencies' }, execution),
    ).rejects.toThrow('requires cwd set to the absolute working directory')
    await expect(
      tool.needsApproval({ ...base, cwd: '/fixture', desc: '   ' }, execution),
    ).rejects.toThrow('requires desc explaining why')
    expect(launches).toEqual([])
  } finally {
    fetch.mockRestore()
  }
})

test('ShellRetryAuthorization distinguishes command, cwd, and workspace mismatches', () => {
  const original: StartShellJobInput = {
    sessionId: 'session-1',
    workspaceId: 'workspace-1',
    revision: 1,
    command: 'mkdir -p sub && npm install',
    cwd: '/fixture',
    shell,
    environment: {},
    sandbox: true,
  }
  const auth = new ShellRetryAuthorization(original)
  const retry = {
    ...original,
    toolCallId: 'retry-1',
    retry: { jobId: 'job-1' },
  }

  expect(() => auth.request({ ...retry, command: 'npm install' })).toThrow(
    'exact command from the failed job',
  )
  expect(() => auth.request({ ...retry, cwd: '/fixture/sub' })).toThrow(
    'absolute working directory of the failed job',
  )
  expect(() => auth.request({ ...retry, revision: 2 })).toThrow(
    'original shell invocation or workspace has changed',
  )
  expect(() => auth.request(retry)).not.toThrow()
})
