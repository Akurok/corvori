/// <reference types="bun-types" />
import {
  executeShellJob,
  executeShellOutput,
  killShell,
  resumeShellJob,
  shellFailure,
  shellHistoryTools,
  shellToModelOutput,
} from '@cv/convex/model/tool/shell'
import { stripTerminalCodes } from '@cv/core/shell/ansi'
import type { ShellToolOutput } from '@cv/core/types/tools'
import { describe, expect, test } from 'bun:test'
import { collect, context, fast, mockSidecar } from '~/tests/helpers/shell-job'
import type { SseEvent } from '~/tests/helpers/shell-job'
import { pageSidecar } from '~/tests/helpers/shell-page'

describe('executeShellJob', () => {
  test('passes the interactive-shell opt-in to the sidecar', async () => {
    const { calls, post, openStream } = mockSidecar([
      { chunk: 'done', status: 'done', exitCode: 0 },
    ])
    await collect(
      executeShellJob(
        { ...context, allowInteractiveShells: true },
        { cmd: 'read line' },
        { post, openStream },
      ),
    )
    expect(calls[0]).toMatchObject({
      path: '/shell/start',
      body: { allowInteractiveShells: true },
    })
  })

  test('streams preliminary terminal output and a final text', async () => {
    const { post, openStream, calls } = mockSidecar([
      { chunk: 'hello ' },
      { chunk: 'world\n' },
      { chunk: '', status: 'done', exitCode: 0 },
    ])

    const outputs = await collect(
      executeShellJob(
        context,
        { cmd: 'echo hi' },
        { ...fast, post, openStream },
      ),
    )

    expect(calls[0]).toEqual({
      path: '/shell/start',
      body: {
        sessionId: 'session-1',
        workspaceId: 'ws-1',
        command: 'echo hi',
        background: false,
        allowInteractiveShells: false,
      },
    })

    const running = outputs.slice(0, -1)
    expect(running.every((o) => o.status === 'running')).toBe(true)
    expect(running.every((o) => o.text === '')).toBe(true)
    expect(running.at(-1)?.term).toBe('hello world\n')

    const final = outputs.at(-1)
    expect(final?.status).toBe('done')
    expect(final?.exitCode).toBe(0)
    expect(final?.text).toBe('hello world')
    expect(final?.term).toBe('hello world\n')
  })

  test('frames non-zero exit codes as data, not errors', async () => {
    const { post, openStream } = mockSidecar([
      { chunk: 'boom\n', status: 'done', exitCode: 3 },
    ])

    const outputs = await collect(
      executeShellJob(
        context,
        { cmd: 'exit 3' },
        { ...fast, post, openStream },
      ),
    )

    expect(outputs.at(-1)?.text).toBe('boom\n(exit code 3)')
    expect(outputs.at(-1)?.exitCode).toBe(3)
    expect(shellToModelOutput({ output: outputs.at(-1)! }).value).toBe(
      'boom\n(exit code 3)',
    )
  })

  test('zero wait starts a background job and returns its number immediately', async () => {
    const { calls, post, openStream, streams } = mockSidecar([])

    const outputs = await collect(
      executeShellJob(
        context,
        { cmd: 'sleep 100', wait: 0 },
        { ...fast, post, openStream, onStarted: async () => 3 },
      ),
    )

    expect(outputs).toHaveLength(1)
    expect(outputs[0]).toMatchObject({ status: 'background', jobNumber: 3 })
    expect(outputs[0].text).toContain('Started background job 3')
    expect(calls).toMatchObject([
      { path: '/shell/start', body: { background: true } },
    ])
    expect(streams()).toBe(0)
  })

  test('carries the sidecar waiting flag into preliminary outputs', async () => {
    const { post, openStream } = mockSidecar([
      { chunk: 'Password: ' },
      { chunk: '', waiting: true },
      { chunk: 'ok\n', waiting: false, status: 'done', exitCode: 0 },
    ])

    const outputs = await collect(
      executeShellJob(
        context,
        { cmd: 'sudo true' },
        { ...fast, post, openStream },
      ),
    )

    const waitingIndex = outputs.findIndex((o) => o.waiting === true)
    expect(waitingIndex).toBeGreaterThan(-1)
    expect(outputs[waitingIndex].status).toBe('running')

    // The waiting=false meta clears the flag on a later preliminary part
    expect(
      outputs
        .slice(waitingIndex + 1)
        .some((o) => o.status === 'running' && o.waiting === false),
    ).toBe(true)

    const final = outputs.at(-1)
    expect(final?.status).toBe('done')
    expect(final?.waiting).toBeUndefined()
  })

  test('detaches a foreground job once it is sent to the background', async () => {
    const { post, openStream } = mockSidecar([
      { chunk: 'working ' },
      { chunk: 'more\n', background: true },
      { chunk: '', status: 'done', exitCode: 0 },
    ])

    const outputs = await collect(
      executeShellJob(
        context,
        { cmd: 'sleep 100' },
        { ...fast, post, openStream },
      ),
    )

    const final = outputs.at(-1)
    // Detaches at the background meta event; never reaches the 'done' event.
    expect(final?.status).toBe('background')
    expect(final?.range).toBeUndefined()
    expect(final?.text).toContain('still running')
  })

  test('heartbeats during silence without dropping or duplicating events', async () => {
    const { post, openStream, streams } = mockSidecar([
      { chunk: 'first ' },
      { chunk: 'second\n', delayMs: 150, status: 'done', exitCode: 0 },
    ])

    const outputs = await collect(
      executeShellJob(
        context,
        { cmd: 'slow' },
        { ...fast, post, openStream, heartbeatMs: 25 },
      ),
    )

    // Heartbeats fired while the job was silent
    const running = outputs.filter((o) => o.status === 'running')
    expect(running.length).toBeGreaterThanOrEqual(3)

    // The delayed chunk is neither lost nor double-appended, and the end
    // event still terminates the single connection
    const final = outputs.at(-1)
    expect(final?.status).toBe('done')
    expect(final?.term).toBe('first second\n')
    expect(final?.text).toBe('first second')
    expect(streams()).toBe(1)
  })

  test('kills the job and finalizes when aborted', async () => {
    const { post, openStream, calls } = mockSidecar([{ chunk: 'partial' }])
    const controller = new AbortController()

    const generator = executeShellJob(
      context,
      { cmd: 'sleep 100' },
      { ...fast, post, openStream, abortSignal: controller.signal },
    )

    const first = await generator.next()
    expect((first.value as ShellToolOutput).status).toBe('running')

    controller.abort()
    const outputs = await collect(generator)

    expect(calls.some((c) => c.path === '/shell/kill')).toBe(true)
    expect(outputs.at(-1)?.status).toBe('killed')
    expect(outputs.at(-1)?.text).toContain('(command was killed)')
  })

  test('throws after repeated stream failures', async () => {
    const post = async <T>(path: string): Promise<T> => {
      if (path === '/shell/start') return { jobId: 'job-1', mode: 'pipe' } as T
      return { ok: true } as T
    }
    // eslint-disable-next-line require-yield
    const openStream = async function* (): AsyncGenerator<SseEvent> {
      throw new Error('connection refused')
    }

    await expect(
      collect(
        executeShellJob(
          context,
          { cmd: 'ls' },
          { ...fast, post, openStream },
        ),
      ),
    ).rejects.toThrow('connection refused')
  })

  test('reports lost jobs when the sidecar forgot them', async () => {
    const post = async <T>(path: string): Promise<T> => {
      if (path === '/shell/start') return { jobId: 'job-1', mode: 'pipe' } as T
      return { ok: true } as T
    }
    // eslint-disable-next-line require-yield
    const openStream = async function* (): AsyncGenerator<SseEvent> {
      throw new Error('Job not found for this session')
    }

    const outputs = await collect(
      executeShellJob(
        context,
        { cmd: 'ls' },
        { ...fast, post, openStream },
      ),
    )
    expect(outputs.at(-1)?.status).toBe('lost')
  })
})

describe('windows', () => {
  test('leaves a running job alive when the window deadline passes', async () => {
    const { post, openStream, calls } = mockSidecar([{ chunk: 'tick\n' }])

    const outputs = await collect(
      executeShellJob(
        context,
        { cmd: 'sleep 100' },
        {
          ...fast,
          post,
          openStream,
          heartbeatMs: 1000,
          windowDeadline: Date.now() + 30,
        },
      ),
    )

    // Still running: the next window picks the job back up
    const final = outputs.at(-1)
    expect(final?.status).toBe('running')
    expect(final?.term).toBe('tick\n')
    expect(calls.some((call) => call.path === '/shell/kill')).toBe(false)
  })

  test('resumes a job where the previous window left off', async () => {
    const { post, openStream, calls, queries } = mockSidecar([
      { chunk: 'more\n', status: 'done', exitCode: 0 },
    ])

    const outputs = await collect(
      resumeShellJob(
        context,
        { jobId: 'job-1', term: 'before\n', termOffset: 0 },
        { ...fast, post, openStream },
      ),
    )

    // Reads from just past the scrollback it was handed, without restarting
    expect(queries[0]).toMatchObject({ jobId: 'job-1', offset: '7' })
    expect(calls.every((call) => call.path !== '/shell/start')).toBe(true)

    const final = outputs.at(-1)
    expect(final?.status).toBe('done')
    expect(final?.term).toBe('before\nmore\n')
    expect(final?.termOffset).toBe(0)
    expect(final?.text).toBe('before\nmore')
  })

  test('marks output dropped before the resumed window as truncated', async () => {
    const { post, openStream } = mockSidecar([
      { chunk: '', status: 'done', exitCode: 0 },
    ])

    const outputs = await collect(
      resumeShellJob(
        context,
        { jobId: 'job-1', term: 'tail\n', termOffset: 4000 },
        { ...fast, post, openStream },
      ),
    )

    const final = outputs.at(-1)
    expect(final?.termOffset).toBe(4000)
    expect(final?.text).toBe('[... output truncated ...]\ntail')
  })
})

describe('executeShellOutput', () => {
  test('returns current output when the job is still running', async () => {
    const sidecar = pageSidecar('working...\n', 'running')

    const outputs = await collect(
      executeShellOutput(context, { jobId: 'job-1', wait: 0 }, sidecar),
    )

    const final = outputs.at(-1)
    expect(final?.status).toBe('background')
    expect(final?.text).toBe('working...\n')
    expect(sidecar.offsets).toEqual([])
  })

  test('waits for completion within the deadline', async () => {
    const sidecar = pageSidecar('step 1\n', 'running')
    sidecar.frames.push({ text: 'done\n', status: 'done', exitCode: 0 })

    const outputs = await collect(
      executeShellOutput(context, { jobId: 'job-1', wait: 5 }, sidecar),
    )

    expect(outputs.at(-1)?.status).toBe('done')
    expect(outputs.at(-1)?.text).toBe('step 1\ndone\n')
  })
})

describe('killShell', () => {
  test('posts a kill for the session', async () => {
    const { post, calls } = mockSidecar([])
    const result = await killShell(context, 'job-9', post)

    expect(result).toBe('Killed job job-9')
    expect(calls).toEqual([
      { path: '/shell/kill', body: { sessionId: 'session-1', jobId: 'job-9' } },
    ])
  })
})

describe('model output mapping', () => {
  const output: ShellToolOutput = {
    jobId: 'job-1',
    status: 'done',
    exitCode: 0,
    text: 'plain output',
    term: '\u001b[31mplain output\u001b[0m',
    termOffset: 0,
  }

  test('emits text only, never the terminal tail', () => {
    expect(shellToModelOutput({ output })).toEqual({
      type: 'text',
      value: 'plain output',
    })
  })

  test('identifies a sandboxed failure when no retry is available', () => {
    const result = shellToModelOutput({
      output: { ...output, sandboxed: true, exitCode: 1, text: 'failed' },
    })
    expect(result.value).toBe(
      'This job ran in the sandbox (workspace-scoped filesystem, clean PATH/HOME, and possible network restrictions); exit errors may be caused by the command itself or by sandbox limits.\nfailed',
    )
  })

  test('summarizes preliminary running outputs', () => {
    const value = shellToModelOutput({
      output: { ...output, status: 'running', text: '' },
    })
    expect(value).toEqual({
      type: 'text',
      value: '(command is still running, job job-1)',
    })
  })

  test('passes through legacy string outputs', () => {
    const output = 'Tool failed: nope' as unknown as ShellToolOutput
    expect(shellToModelOutput({ output })).toEqual({
      type: 'text',
      value: 'Tool failed: nope',
    })
  })

  test('provides history mappers for shell and shell_output', () => {
    const tools = shellHistoryTools()
    expect(Object.keys(tools)).toEqual(['shell', 'shell_output'])
    expect(tools.shell.toModelOutput).toBeDefined()
  })
})

describe('shellFailure', () => {
  test('yields a single failed output', async () => {
    const outputs = await collect(shellFailure('nope'))
    expect(outputs).toHaveLength(1)
    expect(outputs[0].text).toBe('nope')
  })
})

describe('stripTerminalCodes', () => {
  test('removes ANSI color and OSC sequences', () => {
    expect(
      stripTerminalCodes('\u001b[1;31mred\u001b[0m \u001b]0;title\u0007text'),
    ).toBe('red text')
  })

  test('resolves carriage-return overwrites', () => {
    expect(stripTerminalCodes('progress 10%\rprogress 100%\ndone')).toBe(
      'progress 100%\ndone',
    )
    expect(stripTerminalCodes('long line\rok\n')).toBe('okng line\n')
  })

  test('normalizes pty line endings', () => {
    expect(stripTerminalCodes('a\r\nb\r\n')).toBe('a\nb\n')
  })
})
