import { getRateLimitRetryDelay } from '@cv/convex/model/stream/retry'
import { withAgentHome } from '@cv/core/workspace/personal'
import { CONCURRENT_OVERLAP_ISSUE } from '@cv/sidecar/checkpoints/forward'
import * as checkpointModule from '@cv/sidecar/checkpoints/manager'
import { CheckpointManager } from '@cv/sidecar/checkpoints/manager'
import { sameScopes } from '@cv/sidecar/checkpoints/scope'
import type { BeginCapture } from '@cv/sidecar/checkpoints/types'
import { runEvaluationShell } from '@cv/sidecar/eval/shell'
import { editWorkspaceFile, writeWorkspaceFile } from '@cv/sidecar/mcp/workspace/workspace'
import { sessionDirectory } from '@cv/sidecar/session-files/storage'
import { shellWriteScopes } from '@cv/sidecar/shell/directory'
import { killShellJob, pollShellJob } from '@cv/sidecar/shell/registry'
import * as auxiliarySandbox from '@cv/sidecar/shell/sandbox/auxiliary'
import { streamText } from 'ai'
import { afterEach, expect, spyOn, test } from 'bun:test'
import { execFile } from 'node:child_process'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { promisify } from 'node:util'
import { checkpointDeadline } from '~/tests/helpers/checkpoint-barrier'
import { checkpointPersonalFixture, context, finish, restore } from '~/tests/helpers/checkpoint-personal'
import { waitFor } from '~/tests/helpers/shell-registry'
import { skillRequests } from '~/tests/helpers/skill-requests'

const execute = promisify(execFile)
const cleanup: string[] = []
const teardown: Array<() => void> = []
const fixture = () => checkpointPersonalFixture(cleanup, teardown)
afterEach(async () => {
  for (const restore of teardown.splice(0).reverse()) restore()
  await Promise.all(
    cleanup.splice(0).map((root) => rm(root, { recursive: true, force: true })),
  )
})

test('prepares and dispatches a provider request while another same-agent capture backs off', async () => {
  const f = await fixture()
  const project = path.join(f.base, 'other-project')
  await mkdir(project)
  const requests = skillRequests(project)
  teardown.push(requests.restore)
  requests.agent.home = { path: f.home.path, revision: 0 }

  const fallback = globalThis.fetch
  const providerCalls = spyOn(globalThis, 'fetch').mockImplementation(
    (async (url, init) => {
      const request = new URL(String(url))
      if (request.pathname === '/checkpoints/begin') {
        return f.app.request(request.pathname, init)
      }
      if (request.hostname === 'api.openai.com') {
        return Response.json({ error: { message: 'Too many requests' } }, { status: 429 })
      }
      return fallback(url, init)
    }) as typeof fetch,
  )
  teardown.push(() => providerCalls.mockRestore())

  expect(await f.manager.begin(f.first)).toEqual({ queued: false })
  const retry = getRateLimitRetryDelay({ statusCode: 429 }, 50)
  expect(retry).toBeGreaterThan(0)
  const prepared = (await requests.nextTurn('Follow up during the backoff'))!
  expect(requests.rows('changeSets')).toHaveLength(0)
  expect(await prepared.ensureChangesPrepared?.()).toBe(true)
  expect(requests.rows('changeSets')[0].phase).toBe('capturing')
  const errors: unknown[] = []
  const result = streamText({
    model: prepared.resolved.languageModel,
    system: prepared.systemPrompt,
    messages: prepared.messages,
    allowSystemInMessages: true,
    maxRetries: 0,
    onError: ({ error }) => {
      errors.push(error)
    },
  })
  await result.consumeStream()
  expect(errors).toMatchObject([{ statusCode: 429 }])
  expect(await f.manager.reserved(f.first.sessionId)).toBe(true)
})

test.each([false, true])(
  'excludes nested personal storage from an ancestor project scan (Git: %s)',
  async (git) => {
    const f = await fixture()
    const custom = path.join(f.root, 'personal')
    await mkdir(custom)
    const workspace = { ...f.first.workspace, agentHome: { ...f.home, path: custom } }
    const first = { ...f.first, workspace }
    const second = {
      ...f.second,
      workspace: { ...withAgentHome(undefined, workspace.agentHome), sessionFiles: true },
    }
    const projectFile = path.join(f.root, 'project.txt')
    const homeFile = path.join(custom, 'notes.txt')
    const managedFile = path.join(f.home.path, 'notes.txt')
    const otherSession = sessionDirectory(f.second.sessionId)
    await mkdir(otherSession, { recursive: true })
    const sessionFile = path.join(otherSession, 'scratch.txt')
    const files = [projectFile, homeFile, managedFile, sessionFile]
    await Promise.all(files.map((file) => writeFile(file, 'before')))
    if (git) {
      await execute('git', ['init', '-q', f.root])
      await execute('git', ['-C', f.root, 'add', '--', ...files])
    }
    await f.manager.begin(first)
    expect(await f.manager.begin(second)).toEqual({ queued: false })
    await writeWorkspaceFile({
      ...context(second),
      filePath: 'session://scratch.txt',
      content: 'interactive session',
    })
    await writeWorkspaceFile({
      ...context(second),
      filePath: 'agent://notes.txt',
      content: 'interactive home edit',
    })
    await Promise.all([projectFile, managedFile].map((file) => writeFile(file, 'after')))
    const result = await f.manager.finish(finish(first))
    expect(result.publication?.files.map((file) => file.path)).toEqual(['project.txt'])
    const other = await f.manager.finish(finish(second))
    expect(other.publication?.files.map((file) => file.path).sort()).toEqual([
      'agent://notes.txt',
      'session://scratch.txt',
    ])
  },
)

test('personal file reservations survive restart and undo only their own writes', async () => {
  const f = await fixture()
  const firstFile = path.join(f.home.path, 'first.txt')
  const secondFile = path.join(f.home.path, 'second.txt')
  await writeFile(firstFile, 'original')
  await writeFile(secondFile, 'original')
  await f.manager.begin(f.first)
  const write = {
    ...context(f.first),
    filePath: 'agent://first.txt',
    content: 'first edit',
  }
  await writeWorkspaceFile(write)
  const manager = new CheckpointManager(f.storage)
  const mock = spyOn(checkpointModule, 'checkpoints').mockReturnValue(manager)
  try {
    expect(await manager.begin(f.second)).toEqual({ queued: false })
    await manager.begin(f.first)
    const otherWrite = { ...write, ...context(f.second), content: 'later edit' }
    await editWorkspaceFile({
      ...context(f.second),
      filePath: 'agent://second.txt',
      edits: [{ oldText: 'original', newText: 'second edit' }],
    })
    const first = await manager.finish(finish(f.first))
    expect(first.publication?.files.map((file) => file.path)).toEqual([
      'agent://first.txt',
    ])
    const undo = restore(f.first)
    expect((await manager.restore(undo)).conflicts).toEqual([])
    expect(await readFile(firstFile, 'utf8')).toBe('original')
    expect(await readFile(secondFile, 'utf8')).toBe('second edit')
    await manager.restore({
      ...undo,
      operationId: 'redo',
      revision: 1,
      direction: 'reapply',
    })
    await writeWorkspaceFile(otherWrite)
    await manager.finish(finish(f.second))
    const conflict = await manager.restore({
      ...undo,
      operationId: 'undo-again',
      revision: 2,
    })
    expect(conflict.conflicts).toEqual(['agent://first.txt'])
    expect(await readFile(firstFile, 'utf8')).toBe('later edit')
  } finally {
    mock.mockRestore()
  }
})

test('concurrent personal file edits proceed without blocking and record overlap', async () => {
  const f = await fixture()
  const target = path.join(f.home.path, 'notes.txt')
  const filePath = 'agent://notes.txt'
  await f.manager.begin(f.first)
  await f.manager.begin(f.second)
  await writeWorkspaceFile({ ...context(f.first), filePath, content: 'first edit' })

  await checkpointDeadline(writeWorkspaceFile({
    ...context(f.second),
    filePath: 'agent://unrelated.txt',
    content: 'unrelated',
  }))
  await checkpointDeadline(writeWorkspaceFile({
    ...context(f.second),
    filePath,
    content: 'second edit',
  }))
  expect(await readFile(target, 'utf8')).toBe('second edit')

  const first = await f.manager.finish(finish(f.first))
  const second = await f.manager.finish(finish(f.second))
  expect(first.publication?.issues).toContain(CONCURRENT_OVERLAP_ISSUE)
  expect(second.publication?.issues).toContain(CONCURRENT_OVERLAP_ISSUE)
  expect(second.publication?.files.map((file) => file.path).sort()).toEqual([
    'agent://notes.txt',
    'agent://unrelated.txt',
  ])
})

test('an MCP edit proceeds immediately on a shared personal file', async () => {
  const f = await fixture()
  const target = path.join(f.home.path, 'notes.txt')
  const filePath = 'agent://notes.txt'
  await f.manager.begin(f.first)
  await f.manager.begin(f.second)
  await writeWorkspaceFile({ ...context(f.first), filePath, content: 'first edit' })

  const response = await checkpointDeadline(Promise.resolve(f.app.request('/mcp', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
    },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: {
        name: 'edit_file',
        arguments: {
          ...context(f.second),
          path: filePath,
          edits: [{ oldText: 'first edit', newText: 'second edit' }],
        },
      },
    }),
  })))
  const outcome = await response.json() as { result: { isError?: boolean } }
  expect(outcome.result.isError).toBeFalsy()
  expect(await readFile(target, 'utf8')).toBe('second edit')
})

test('a read-only shell evaluation can dispatch while the workspace is active', async () => {
  const f = await fixture()
  await f.manager.begin(f.first)
  await writeWorkspaceFile({
    ...context(f.first),
    filePath: 'agent://reserved.txt',
    content: 'first',
  })
  const sandbox = spyOn(auxiliarySandbox, 'prepareAuxiliaryShell').mockResolvedValue({
    prepared: { file: process.execPath, args: ['-p', '"read only"'], env: {} },
    cleanup: async () => {},
  })
  teardown.push(() => sandbox.mockRestore())
  const access = { ...context(f.second), readOnlyWorkspace: true as const }
  const output = await checkpointDeadline(
    runEvaluationShell(access, ['echo read only'], AbortSignal.timeout(3000), 'prompt'),
  )
  expect(output.trim()).toBe('read only')
  expect(sandbox.mock.calls[0]?.[0]).toMatchObject({ readOnlyWorkspace: true })
})

test.skipIf(process.platform === 'win32')(
  'captures personal edits made by sequential shell evaluations across concurrent turns',
  async () => {
    const f = await fixture()
    const target = path.join(f.home.path, 'eval.txt')
    await writeFile(target, 'before')
    await f.manager.begin(f.first)
    await f.manager.begin(f.second)
    const options = { unrestricted: true as const }
    const signal = AbortSignal.timeout(5000)
    expect(
      await runEvaluationShell(
        { ...context(f.first), ...options },
        ['printf evaluated > "$AGENT_DIR/eval.txt"'],
        signal,
        'prompt',
      ),
    ).toBe('')
    expect(await readFile(target, 'utf8')).toBe('evaluated')
    const first = await f.manager.finish(finish(f.first))
    expect(first.publication?.files.map((file) => file.path)).toEqual([
      'agent://eval.txt',
    ])
    expect(
      await runEvaluationShell(
        { ...context(f.second), ...options },
        ['printf second > "$AGENT_DIR/eval.txt"'],
        signal,
        'prompt',
      ),
    ).toBe('')
    expect(await readFile(target, 'utf8')).toBe('second')
    await f.manager.finish(finish(f.second))
    await f.manager.restore(restore(f.second))
    await f.manager.restore(restore(f.first))
    expect(await readFile(target, 'utf8')).toBe('before')
  },
)

test.skipIf(process.platform === 'win32')(
  'a background shell settles its own personal folder without blocking other turns',
  async () => {
    const f = await fixture()
    const captured = path.join(f.home.path, 'shell.txt')
    await writeFile(captured, 'before')
    await f.manager.begin(f.first)
    const start = (turn: BeginCapture, command: string) =>
      f.app.request('/shell/start', {
        method: 'POST',
        body: JSON.stringify({ ...context(turn), command, background: true }),
      })
    const response = await start(f.first,
      'printf after > "$AGENT_DIR/shell.txt"; echo ready; sleep 60')
    expect(response.ok).toBe(true)
    const { jobId } = await response.json() as { jobId: string }
    const poll = () => pollShellJob(jobId, f.first.sessionId, 0)
    try {
      await waitFor(() => poll().chunk.includes('ready'))
      expect(await f.manager.begin(f.second)).toEqual({ queued: false })

      const secondShell = await start(f.second, 'echo released')
      expect(secondShell.ok).toBe(true)
      const followup = await secondShell.json() as { jobId: string }
      const followupPoll = () => pollShellJob(followup.jobId, f.second.sessionId, 0)
      await waitFor(() => followupPoll().status !== 'running')
      expect(followupPoll().chunk).toContain('released')

      const result = await f.manager.finish(finish(f.first))
      expect(result.released).toBe(false)
      expect(result.publication?.files.map((file) => file.path)).toEqual([
        'agent://shell.txt',
      ])
      killShellJob(jobId, f.first.sessionId)
      await waitFor(() => poll().status !== 'running')
      expect((await f.manager.settle(f.first.groupId, 'late')).released).toBe(true)

      await checkpointDeadline(editWorkspaceFile({
        ...context(f.second),
        filePath: 'agent://shell.txt',
        edits: [{ oldText: 'after', newText: 'second edit' }],
      }))
      expect(await readFile(captured, 'utf8')).toBe('second edit')
      await f.manager.finish(finish(f.second))
      await f.manager.restore(restore(f.second))
      expect(await readFile(captured, 'utf8')).toBe('after')
      await f.manager.restore(restore(f.first))
      expect(await readFile(captured, 'utf8')).toBe('before')
    } finally {
      if (poll().status === 'running') {
        killShellJob(jobId, f.first.sessionId)
        await waitFor(() => poll().status !== 'running')
      }
    }
  },
)

test('sameScopes is symmetric and shellWriteScopes deduplicates overlapping entries', () => {
  const a = { path: '/a' }
  const b = { path: '/b' }
  expect(sameScopes([a, a], [a, b])).toBe(false)
  expect(sameScopes([a, b], [a, a])).toBe(false)
  expect(sameScopes([a, b], [b, a])).toBe(true)

  const scopes = shellWriteScopes(
    ['/repo', '/repo', '/home/agent'],
    { AGENT_DIR: '/home/agent' },
    ['/extra', '/extra', '/home/agent'],
  )
  expect(scopes).toEqual([
    { path: '/repo', excludes: [] },
    { path: '/home/agent' },
    { path: '/extra' },
  ])
})
