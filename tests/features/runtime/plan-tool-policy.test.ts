import { isReadOnlyShellCommand } from '@cv/convex/lib/tool/approval'
import { getEnabledTools } from '@cv/convex/model/tool/build'
import { resolveToolManifest } from '@cv/convex/model/tool/manifest'
import { withPlanModeReminders } from '@cv/convex/model/tool/plan'
import { PLAN_TOOL_TOGGLE } from '@cv/core/const'
import { describe, expect, spyOn, test } from 'bun:test'
import { shellOutput } from '~/tests/helpers/plan-mode'

describe('read-only shell commands', () => {
  test.each([
    'git log --oneline',
    'ls -la',
    'cat package.json',
    'grep -rn x',
    'find . -maxdepth 2 -type d',
    "sed -n '1,50p' file.txt",
    'ls -la && echo "---GIT---" && git log --oneline -5 2>/dev/null && echo "---ROOT FILES---" && find . -maxdepth 2 -type d | head -50',
  ])('allows %s', (command) => {
    expect(isReadOnlyShellCommand(command)).toBe(true)
  })

  test.each([
    'rm -rf dist',
    'echo hi > file.txt',
    'git commit -m "x"',
    'npm install',
    'ls $(rm -rf /)',
    'find . -name "*.tmp" -delete',
    "sed -i 's/a/b/' file.txt",
  ])('rejects %s', (command) => {
    expect(isReadOnlyShellCommand(command)).toBe(false)
  })

  test('rejects a chain that mixes read-only and write segments', () => {
    expect(isReadOnlyShellCommand('git log && git push')).toBe(false)
  })
})

describe('frozen tool manifest', () => {
  const session = {
    _id: 'session_1',
    mode: 'plan',
    workspace: { workspaceId: 'ws_1' },
    toolApprovals: undefined,
  } as never

  const agentTools = [
    'read_file',
    'edit_files',
    'task',
    'shell',
    'web_fetch',
    PLAN_TOOL_TOGGLE,
  ]

  const manifestFor = (
    tools: string[] = agentTools,
    over: Record<string, unknown> = {},
  ) =>
    resolveToolManifest({
      agent: { tools } as never,
      invoker: { role: 'admin' } as never,
      session,
      resources: { settings: null, mcpServers: [] },
      spawnableAgents: [],
      ...over,
    } as never)

  test('advertises only the two draft tools in plan mode', () => {
    expect(manifestFor().names.filter(name => name.includes('plan')))
      .toEqual(['write_plan', 'edit_plan'])
    expect(manifestFor(agentTools, { session: { mode: undefined } }).names)
      .not.toContain('write_plan')
  })

  test('shell companions ride along with shell', () => {
    expect(manifestFor().names).toContain('shell_output')
    expect(manifestFor().names).toContain('kill_shell')
    expect(manifestFor(['read_file']).names).not.toContain('shell_output')
  })

  test('planning tools need the toggle and an admin invoker', () => {
    const withoutToggle = manifestFor(['read_file']).names
    expect(withoutToggle).not.toContain('write_plan')
    expect(withoutToggle).not.toContain('edit_plan')

    const asUser = manifestFor(agentTools, {
      invoker: { role: 'user' },
    }).names
    expect(asUser).not.toContain('write_plan')
    expect(asUser).not.toContain('edit_plan')
  })

  test('subagents cannot edit the shared plan', () => {
    const names = manifestFor(agentTools, {
      session: { ...(session as object), parent: { sessionId: 'session_p' } },
    }).names

    expect(names.filter(name => name.includes('plan'))).toEqual([])
  })

  test('the task roster is frozen into the description', async () => {
    const manifest = manifestFor(agentTools, {
      spawnableAgents: [{ name: 'Explore', description: 'Searches' }],
    })
    expect(manifest.names).toContain('task')
    expect(manifest.taskRoster).toContain('- Explore: Searches')

    const tools = await getEnabledTools(manifest, session, null, {
      ctx: fakeCtx,
    })
    expect(tools.task?.description).toContain('- Explore: Searches')
  })

  const fakeCtx = {
    runQuery: async () => null,
    runMutation: async () => undefined,
  } as never

  const planCtx = {
    runQuery: async () => 'plan',
    runMutation: async () => undefined,
  } as never

  test('write_file stays on the wire but refuses in plan mode', async () => {
    const manifest = manifestFor()
    const tools = await getEnabledTools(manifest, session, null, {
      ctx: planCtx,
    })

    expect(Object.keys(tools)).toContain('write_file')
    expect(
      tools.write_file.execute?.({ path: 'a.ts', content: 'x' }, {} as never),
    ).rejects.toThrow('Plan mode is active')
    expect(
      tools.edit_file.execute?.({ path: 'a.ts', edits: [] }, {} as never),
    ).rejects.toThrow('Plan mode is active')
  })

  test('plan mode gates non-read-only shell commands behind approval', async () => {
    const fetch = spyOn(globalThis, 'fetch')
      .mockRejectedValue(new Error('Unexpected sidecar request'))
      .mockResolvedValueOnce(Response.json({
        sandbox: { platform: 'darwin', availability: { status: 'available' } },
      }))
      .mockResolvedValueOnce(
        Response.json({ ready: true, cwd: '/fixture', sensitivePaths: [] }),
      )
    try {
      const tools = await getEnabledTools(manifestFor(), session, null, {
        ctx: planCtx,
      })
      const needsApproval = tools.shell.needsApproval
      if (typeof needsApproval !== 'function') throw new Error('Missing shell gate')
      const execution = { toolCallId: 'shell', messages: [], context: undefined as never }
      expect(await needsApproval({ cmd: 'rm -rf src' }, execution)).toBe(true)
      expect(await needsApproval({ cmd: 'find . -delete' }, execution)).toBe(true)
    } finally {
      fetch.mockRestore()
    }
  })

  test.each([
    { name: 'no saved settings', settings: null, allowed: true },
    { name: 'missing preference', settings: {}, allowed: true },
    {
      name: 'explicit opt-out',
      settings: { allowSandboxNetworkAccess: false },
      allowed: false,
    },
  ])('passes the sandbox network preference in plan mode with $name',
    async ({ settings, allowed }) => {
      const fetch = spyOn(globalThis, 'fetch')
        .mockRejectedValue(new Error('Unexpected sidecar request'))
        .mockResolvedValueOnce(Response.json({
          sandbox: { platform: 'linux', availability: { status: 'available' } },
        }))
        .mockResolvedValueOnce(Response.json({ jobId: 'job', mode: 'pipe' }))
      try {
        const tools = await getEnabledTools(
          manifestFor(),
          session,
          { settings, mcpServers: [] },
          { ctx: planCtx },
        )
        const execution = {
          toolCallId: 'shell',
          messages: [],
          context: undefined as never,
        }
        const output = tools.shell.execute!({ cmd: 'pwd', wait: 0 }, execution)
        await Array.fromAsync(output as AsyncIterable<unknown>)
        const [url, request] = fetch.mock.calls.at(-1)!
        expect(new URL(String(url)).pathname).toBe('/shell/sandbox/start')
        const body = JSON.parse(String(request?.body))
        expect(body.readOnlyWorkspace).toBe(true)
        expect(body.allowSandboxNetworkAccess).toBe(allowed)
      } finally {
        fetch.mockRestore()
      }
    })

  test('the real shell execute stays synchronously iterable', async () => {
    const tools = await getEnabledTools(manifestFor(), session, null, {
      ctx: planCtx,
    })

    const result = tools.shell.execute?.({ cmd: 'rm -rf src' }, {} as never)
    expect(Symbol.asyncIterator in (result as object)).toBe(true)

    // Close without consuming: the generator never started, no sidecar call
    await (result as AsyncGenerator).return(undefined)
  })

  test('children have no draft tools even in plan mode', async () => {
    const childSession = {
      _id: 'session_child',
      workspace: { workspaceId: 'ws_1' },
      toolApprovals: undefined,
      parent: { sessionId: 'session_parent' },
      mode: 'plan',
    } as never

    const tools = await getEnabledTools(
      manifestFor(agentTools, { session: childSession }),
      childSession,
      null,
      { ctx: {} as never },
    )

    expect(tools.write_plan).toBeUndefined()
    expect(tools.edit_plan).toBeUndefined()
  })
})

describe('plan mode reminders', () => {
  const planContext = {
    ctx: { runQuery: async () => 'plan' },
    sessionId: 'session_1',
  } as never

  const normalContext = {
    ctx: { runQuery: async () => null },
    sessionId: 'session_1',
  } as never

  test('rides a reminder on string tool outputs while planning', async () => {
    const tools = withPlanModeReminders(
      { read_file: { execute: async () => 'file contents' } } as never,
      planContext,
    )

    const output = await tools.read_file!.execute?.({} as never, {} as never)

    expect(output).toContain('file contents')
    expect(output).toContain('<system-reminder>\nPlan mode is active')
  })

  test('stays silent outside plan mode', async () => {
    const tools = withPlanModeReminders(
      { read_file: { execute: async () => 'file contents' } } as never,
      normalContext,
    )

    const output = await tools.read_file!.execute?.({} as never, {} as never)

    expect(output).toBe('file contents')
  })

  test('rides the reminder on the final streaming output only', async () => {
    async function* run() {
      yield shellOutput('running', '')
      yield shellOutput('completed', 'done')
    }
    const tools = withPlanModeReminders(
      { shell: { execute: () => run() } } as never,
      planContext,
    )

    // The result must be a synchronously returned async iterable — the SDK
    // detects streaming tools on the raw return value, and a promise-wrapped
    // generator would itself become the (uncloneable) tool output
    const result = tools.shell!.execute?.({} as never, {} as never)
    expect(Symbol.asyncIterator in (result as object)).toBe(true)

    const outputs: { text: string }[] = []
    for await (const output of result as AsyncIterable<{ text: string }>) {
      outputs.push(output)
    }

    expect(outputs[0]?.text).toBe('')
    expect(outputs.at(-1)?.text).toContain(
      '<system-reminder>\nPlan mode is active',
    )
  })

  test('plan tool outputs skip the reminder', async () => {
    const writes: unknown[] = []
    const ctx = {
      runQuery: async () => 'plan',
      runMutation: async (_ref: unknown, args: unknown) => {
        writes.push(args)
      },
    } as never
    const session = {
      _id: 'session_1',
      mode: 'plan',
      workspace: { workspaceId: 'ws_1' },
      toolApprovals: undefined,
    } as never

    const tools = await getEnabledTools(
      resolveToolManifest({
        agent: { tools: [PLAN_TOOL_TOGGLE] } as never,
        invoker: { role: 'admin' } as never,
        session,
        resources: { settings: null, mcpServers: [] },
        spawnableAgents: [],
      } as never),
      session,
      null,
      { ctx, execution: { streamId: 'stream' as never, generation: 1 } },
    )

    const output = await tools.write_plan.execute?.(
      { content: '# Plan' },
      { toolCallId: 'write' } as never,
    )

    expect(output).toBe('Plan saved.')
    expect(writes).toEqual([{
      streamId: 'stream',
      generation: 1,
      toolCallId: 'write',
      content: '# Plan',
    }])
  })
})
