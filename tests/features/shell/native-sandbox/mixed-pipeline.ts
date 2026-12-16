import { retrySessionGrant, type ShellRetryReview } from '@cv/convex/lib/tool/shellRetryApproval'
import type { WorkspaceToolContext } from '@cv/convex/model/tool/context'
import type { ShellJobInput } from '@cv/convex/model/tool/shell'
import { createKillShellTool } from '@cv/convex/model/tool/shellTools'
import type { ShellToolOutput } from '@cv/core/types/tools'
import { expect, test } from 'bun:test'
import { spawnSync } from 'node:child_process'
import { existsSync, statSync } from 'node:fs'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { isAlive } from '~/tests/helpers/shell-registry'
import { waitFor } from '~/tests/setup/wait'

const windows = process.platform === 'win32'

type MixedPipelineFixture = {
  context: WorkspaceToolContext
  sandbox: string
  url: string
  requestCount: () => number
  approveRequest: (input: ShellJobInput, id: string) => Promise<unknown>
  previewRetry: (input: ShellJobInput, id: string) => Promise<ShellRetryReview | undefined>
  execute: (input: ShellJobInput, id: string) => Promise<ShellToolOutput>
  readFinishedJob: (
    first: ShellToolOutput,
    id: string,
  ) => Promise<ShellToolOutput>
}

export function registerMixedPipelineTests(
  fixture: () => MixedPipelineFixture,
) {
  test('a saved prefix gives the producer host access and keeps the filter sandboxed', async () => {
    const { context, sandbox, url, requestCount, approveRequest, execute } =
      fixture()
    await writeFile(join(sandbox, 'verify.cjs'), [
      "const fs = require('node:fs')",
      'const [repo, url, merge] = process.argv.slice(2)',
      "if (fs.readFileSync('protected.private', 'utf8') !== 'fixture') process.exit(1)",
      'fetch(url).then(r => r.text()).then(text => { console.log(repo, text); if (merge) console.error(merge) })',
    ].join('\n'))
    await writeFile(join(sandbox, 'ordinary-filter'), 'workspace-readable')
    await writeFile(join(sandbox, 'filter.cjs'), [
      "const fs = require('node:fs')",
      'async function run() {',
      '  const url = process.argv[2]',
      "  const input = fs.readFileSync(0, 'utf8')",
      "  console.log(fs.readFileSync('ordinary-filter', 'utf8'))",
      '  let readable = false',
      "  try { fs.readFileSync('protected.private'); readable = true } catch {}",
      '  const online = await fetch(url, { signal: AbortSignal.timeout(2000) }).then(() => true, () => false)',
      "  console.log(readable ? 'readable' : 'protected', online ? 'online' : 'offline')",
      '  console.log(input.trim())',
      '}',
      'run().catch(error => { console.error(error); process.exitCode = 1 })',
    ].join('\n'))

    const command = 'node verify.cjs "owner/repo" ' + url
    const input = { cmd: command }
    const before = requestCount()

    const sandboxed = await execute(input, 'no-prefix')
    expect(sandboxed.sandboxed).toBe(true)
    expect(sandboxed.exitCode).not.toBe(0)
    expect(requestCount()).toBe(before)

    let grants = ['node verify.cjs']
    context.approvals = async () => ({ shell: grants })

    try {
      expect(await approveRequest(input, 'host-prefix')).toBe('not-applicable')
      const host = await execute(input, 'host-prefix')
      expect(host.sandboxed).toBeUndefined()
      expect(host.exitCode, host.text).toBe(0)
      expect(host.text.trim()).toBe('owner/repo ok')
      expect(requestCount()).toBe(before + 1)

      const pipeline = {
        cmd: `${command} merged 2>&1 | node filter.cjs ${url}`,
      }
      expect(await approveRequest(pipeline, 'mixed')).toBe('not-applicable')
      const mixed = await execute(pipeline, 'mixed')
      expect(mixed.sandboxed).toBe(true)
      expect(mixed.exitCode, mixed.text).toBe(0)
      expect(mixed.text.trim().split(/\r?\n/)).toEqual([
        'workspace-readable',
        'protected offline',
        'owner/repo ok',
        'merged',
      ])
      expect(requestCount()).toBe(before + 2)

      grants = [...grants, 'node filter.cjs']
      expect(await approveRequest(pipeline, 'host-pipeline')).toBe(
        'not-applicable',
      )
      const piped = await execute(pipeline, 'host-pipeline')
      expect(piped.sandboxed).toBeUndefined()
      expect(piped.exitCode, piped.text).toBe(0)
      expect(piped.text).toContain('readable online')
      expect(requestCount()).toBe(before + 4)
    } finally {
      delete context.approvals
    }
  })

  test.skipIf(windows)('head closes a granted producer after its last line', async () => {
    const { context, execute } = fixture()
    context.approvals = async () => ({ shell: ['yes'] })
    try {
      const input = { cmd: 'yes "owner/repo|other" | head -100' }
      const output = await execute(input, 'mixed-head')
      expect(output.sandboxed).toBe(true)
      expect(output.exitCode, output.text).toBe(0)
      expect(output.text.trim().split(/\r?\n/)).toEqual(
        Array<string>(100).fill('owner/repo|other'),
      )
    } finally {
      delete context.approvals
    }
  })

  test.skipIf(windows)('an && chain applies each command’s approval and stops on failure',
    async () => {
      const { context, sandbox, url, requestCount, execute } = fixture()
      await writeFile(join(sandbox, 'chain-host.cjs'), [
        "const fs = require('node:fs')",
        "if (process.argv[2] === 'fail') process.exit(42)",
        'fetch(process.argv[2]).then(async response => {',
        "  fs.writeFileSync('chain.private', await response.text())",
        "  console.log('online')",
        '})',
      ].join('\n'))
      await writeFile(join(sandbox, 'chain-sandbox.cjs'), [
        "const fs = require('node:fs')",
        "try { fs.readFileSync('chain.private'); process.exit(17) } catch {}",
        'fetch(process.argv[2], { signal: AbortSignal.timeout(2000) }).then(',
        "  () => process.exit(17), () => console.log('protected offline'),",
        ')',
      ].join('\n'))

      const host = 'node chain-host.cjs'
      const tail = `node chain-sandbox.cjs ${url} && echo finished`
      context.approvals = async () => ({ shell: [host] })

      try {
        const before = requestCount()
        const result = await execute({ cmd: `${host} ${url} && ${tail}` },
          'chain-success')
        expect(result.sandboxed).toBe(true)
        expect(result.exitCode, result.text).toBe(0)
        expect(result.text.trim().split(/\r?\n/)).toEqual([
          'online',
          'protected offline',
          'finished',
        ])
        expect(requestCount()).toBe(before + 1)

        const failure = await execute({ cmd: `${host} fail && ${tail}` }, 'chain-failure')
        expect(failure.exitCode).toBe(42)
        expect(failure.text.trim()).toBe('')
        expect(failure.retryCwd).toBeUndefined()
        expect(requestCount()).toBe(before + 1)
      } finally {
        delete context.approvals
      }
    })

  test.skipIf(windows)(
    'a successful filter preserves an upstream retry without widening it',
    async () => {
      const { context, sandbox, url, approveRequest, previewRetry, execute } = fixture()
      await writeFile(join(sandbox, 'scoped-fetch.cjs'), [
        'fetch(process.argv[2]).then(r => r.text()).then(console.log, () => process.exit(42))',
      ].join('\n'))
      await writeFile(join(sandbox, 'scoped-filter.cjs'), [
        "const fs = require('node:fs')",
        "process.stdout.write(fs.readFileSync(0, 'utf8'))",
        "try { fs.readFileSync('protected.private'); console.log('host') }",
        "catch { console.log('sandbox') }",
      ].join('\n'))
      const producer = `node scoped-fetch.cjs ${url}`
      const cmd = `${producer} | node scoped-filter.cjs`

      const first = await execute({ cmd }, 'scoped-pipe-first')
      expect(first.exitCode, first.text).toBe(0)
      expect(first.retryCwd).toBe(sandbox)
      expect(first.retryStage).toMatchObject({
        command: producer + ' ',
        index: 0,
        operator: '|',
        exitCode: 42,
      })

      const retry = retryInput(cmd, first)
      const call = 'scoped-pipe-approved'
      expect(await approveRequest(retry, call)).toBe('user-approval')
      const review = await previewRetry(retry, call)
      expect(review?.stage).toEqual(first.retryStage!)
      expect(retrySessionGrant(retry, review, {}, 'normal'))
        .toMatchObject({ list: 'shell', patterns: ['node scoped-fetch.cjs'] })
      // Saving a prefix during approval must not broaden the immediate replay.
      context.approvals = async () => ({ shell: ['node'] })
      try {
        const replay = await execute(retry, call)
        expect(replay.exitCode, replay.text).toBe(0)
        expect(replay.text.trim().split(/\r?\n/)).toEqual(['ok', 'sandbox'])
        expect(replay.retryCwd).toBeUndefined()
      } finally {
        delete context.approvals
      }
    },
  )

  test.skipIf(windows)('successive chain retries resume at the failed stage',
    async () => {
      const { sandbox, url, requestCount, approveRequest, execute } = fixture()
      await writeFile(join(sandbox, 'scoped-chain.cjs'), [
        'const [step, url] = process.argv.slice(2)',
        "if (!url) require('node:fs').appendFileSync('scoped-starts', 'x')",
        'else fetch(url).then(() => console.log(step), () => process.exit(42))',
      ].join('\n'))
      const producer = 'node scoped-chain.cjs'
      const cmd = [
        `${producer} prepare`,
        `${producer} first ${url}`,
        `${producer} second ${url}`,
        'echo finished',
      ].join(' && ')
      const before = requestCount()
      const first = await execute({ cmd }, 'scoped-chain-first')
      expect(first.exitCode).toBe(42)
      expect(first.retryStage).toMatchObject({ index: 1, operator: '&&' })

      const retry = retryInput(cmd, first)
      expect(await approveRequest(retry, 'scoped-chain-retry')).toBe('user-approval')
      const second = await execute(retry, 'scoped-chain-retry')
      expect(second.exitCode).toBe(42)
      expect(second.text.trim()).toBe('first')
      expect(second.retryStage).toMatchObject({ index: 2, operator: '&&' })
      expect(requestCount()).toBe(before + 1)

      const again = retryInput(cmd, second)
      expect(await approveRequest(again, 'scoped-chain-again')).toBe('user-approval')
      const done = await execute(again, 'scoped-chain-again')
      expect(done.exitCode, done.text).toBe(0)
      expect(done.text.trim().split(/\r?\n/)).toEqual(['second', 'finished'])
      expect(requestCount()).toBe(before + 2)
      expect(await readFile(join(sandbox, 'scoped-starts'), 'utf8')).toBe('x')
    })

  test.skipIf(windows)('closing a sandboxed producer early offers no retry', async () => {
    const { execute } = fixture()
    const result = await execute({ cmd: 'yes hello | head -1' }, 'scoped-early-pipe')
    expect(result.exitCode, result.text).toBe(0)
    expect(result.text.trim().split(/\r?\n/)).toContain('hello')
    expect(result.retryCwd).toBeUndefined()
  })

  test('an early host consumer closes a sandboxed producer', async () => {
    const { context, sandbox, execute } = fixture()
    await writeFile(join(sandbox, 'mixed-produce.cjs'), [
      'process.stdout.on("error", () => process.exit(17))',
      'const bytes = Buffer.alloc(65536)',
      'function write() { while (process.stdout.write(bytes)) {} }',
      'process.stdout.on("drain", write)',
      'write()',
    ].join('\n'))
    await writeFile(
      join(sandbox, 'mixed-consume.cjs'),
      'process.stdin.once("data", () => process.stdout.write("stopped\\n", () => process.exit(0)))',
    )

    const filter = 'node mixed-consume.cjs'
    context.approvals = async () => ({ shell: [filter] })
    try {
      const output = await execute({
        cmd: `node mixed-produce.cjs | ${filter}`,
      }, 'mixed-early')
      expect(output.exitCode, output.text).toBe(0)
      expect(output.text.trim()).toBe('stopped')
    } finally {
      delete context.approvals
    }
  })

  test('a failed mixed pipeline replays the original stages once after approval', async () => {
    const { context, sandbox, approveRequest, execute } = fixture()
    const marker = join(sandbox, 'mixed-retry-starts')
    await writeFile(join(sandbox, 'mixed-retry-producer.cjs'), [
      "require('node:fs').appendFileSync('mixed-retry-starts', 'x')",
      "console.log('piped output')",
    ].join('\n'))
    await writeFile(join(sandbox, 'mixed-retry-filter.cjs'), [
      "const fs = require('node:fs')",
      "process.stdout.write(fs.readFileSync(0, 'utf8'))",
      "try { console.log(fs.readFileSync('protected.private', 'utf8')) }",
      'catch { process.exitCode = 42 }',
    ].join('\n'))

    const command =
      'node mixed-retry-producer.cjs | node mixed-retry-filter.cjs'
    context.approvals = async () => ({
      shell: ['node mixed-retry-producer.cjs'],
    })

    try {
      const first = await execute({ cmd: command }, 'mixed-retry-first')
      expect(first.text.trim()).toBe('piped output')
      expect(first.exitCode).toBe(42)
      expect(first.retryCwd).toBe(sandbox)
      if (!windows) {
        expect(first.retryStage).toMatchObject({ index: 1, operator: '|' })
      }
      if (process.platform === 'darwin') {
        expect(first.sandboxDenials).toContainEqual({
          access: 'filesystem',
          operation: 'file-read-data',
          target: join(sandbox, 'protected.private'),
        })
      }

      const retry = {
        cmd: command,
        cwd: first.retryCwd,
        desc: 'Read the protected fixture',
        retry: { jobId: String(first.jobNumber) },
      }
      const call = 'mixed-retry-approved'
      expect(await approveRequest(retry, call)).toBe('user-approval')
      expect(await readFile(marker, 'utf8')).toBe('x')

      const attempts = await Promise.allSettled([
        execute(retry, call),
        execute(retry, call),
      ])
      const results = attempts.flatMap((r) =>
        r.status === 'fulfilled' ? [r.value] : []
      )
      expect(results).toHaveLength(1)
      expect(results[0]?.exitCode).toBe(0)
      expect(results[0]?.text).toContain('fixture')
      expect(await readFile(marker, 'utf8')).toBe('xx')
    } finally {
      delete context.approvals
    }
  })

  test('cancelling a mixed background job terminates all stages', async () => {
    const { context, sandbox, execute, readFinishedJob } = fixture()
    await writeFile(join(sandbox, 'mixed-wait.cjs'), [
      "const fs = require('node:fs')",
      "const fd = fs.openSync(process.argv[2], 'wx')",
      // Bubblewrap has its own PID namespace. A lock on the shared open file
      // description lets the host observe the actual child's lifetime.
      "if (process.platform === 'linux') require('node:child_process').execFileSync('flock', ['-x', '3'], {stdio:['ignore','ignore','pipe',fd]})",
      'fs.writeSync(fd, String(process.pid))',
      'setTimeout(() => {}, 25000)',
    ].join('\n'))

    const producer = 'node mixed-wait.cjs host-pid'
    const command = `${producer} | node mixed-wait.cjs sandbox-pid`
    context.approvals = async () => ({ shell: [producer] })

    try {
      const first = await execute({ cmd: command, wait: 0 },
        'mixed-background')
      expect(first.status).toBe('background')

      const markers = ['host-pid', 'sandbox-pid'].map((name) =>
        join(sandbox, name)
      )
      await waitFor('both stages to start',
        () =>
          markers.every(path => existsSync(path) && statSync(path).size > 0))
      const pids = await Promise.all(
        markers.map(async (path) => Number(await readFile(path, 'utf8'))),
      )
      const running = (index: number) =>
        process.platform === 'linux'
          ? spawnSync('flock', ['-n', markers[index]!, 'true']).status === 1
          : isAlive(pids[index]!)
      expect(markers.every((_, index) => running(index))).toBe(true)

      const kill = await createKillShellTool(context)
      await kill.execute!({ jobId: String(first.jobNumber) }, {
        toolCallId: 'mixed-cancel',
        messages: [],
        context: undefined as never,
      })
      expect((await readFinishedJob(first, 'mixed-cancel-result')).status).toBe(
        'killed',
      )
      await waitFor('both stages to exit',
        () => markers.every((_, index) => !running(index)), 5000)
    } finally {
      delete context.approvals
    }
  })
}

function retryInput(cmd: string, result: ShellToolOutput): ShellJobInput {
  return {
    cmd,
    cwd: result.retryCwd,
    desc: 'Retry the failed fixture request',
    retry: { jobId: String(result.jobNumber) },
  }
}
