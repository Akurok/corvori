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
    const input = { command }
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
        command: `${command} merged 2>&1 | node filter.cjs ${url}`,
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

  test.skipIf(windows)('head closes a granted producer after its last line',
    async () => {
      const { context, execute } = fixture()
      context.approvals = async () => ({ shell: ['yes'] })
      try {
        const input = { command: 'yes "owner/repo|other" | head -100' }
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
        command: `node mixed-produce.cjs | ${filter}`,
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
      const first = await execute({ command }, 'mixed-retry-first')
      expect(first.text.trim()).toBe('piped output')
      expect(first.exitCode).toBe(42)
      expect(first.retryCwd).toBe(sandbox)
      if (process.platform === 'darwin') {
        expect(first.sandboxDenials).toContainEqual({
          access: 'filesystem',
          operation: 'file-read-data',
          target: join(sandbox, 'protected.private'),
        })
      }

      const retry = {
        command,
        cwd: first.retryCwd,
        description: 'Read the protected fixture',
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
      const first = await execute({ command, wait_seconds: 0 },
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
