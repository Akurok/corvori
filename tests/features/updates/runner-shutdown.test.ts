import { afterEach, beforeEach, expect, test } from 'bun:test'
import { spawn } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { shouldSuppressLogLine } from '~/scripts/runner/logs'
import { bun, ProcessManager } from '~/scripts/runner/processes'

let root: string
let manager: ProcessManager

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'corvori-runner-shutdown-'))
  manager = new ProcessManager({
    cwd: root,
    env: process.env,
    filterLogs: true,
    isolateProcessGroups: true,
    logDir: join(root, 'logs'),
    mode: 'dev',
  })
})

afterEach(async () => {
  await manager?.stopAll()
  await rm(root, { force: true, recursive: true })
})

function service(name: string, signal: NodeJS.Signals) {
  return `
    import { appendFileSync } from 'node:fs'
    process.on(${JSON.stringify(signal)}, () => {
      appendFileSync('shutdown-order', ${JSON.stringify(name + '\n')})
      process.exit(0)
    })
    setInterval(() => {}, 1000)
    console.log('ready')
  `
}

test.skipIf(process.platform === 'win32')(
  'stops the frontend process group before draining Convex and the sidecar',
  async () => {
    const frontend = await manager.spawn(
      'vite-dev',
      bun(
        '--no-env-file',
        '-e',
        `process.on('SIGTERM', () => {})
         const worker = Bun.spawn(${
           JSON.stringify(
             bun('--no-env-file', '-e', service('frontend worker', 'SIGTERM')),
           )
         }, { stdout: 'inherit' })
         await worker.exited`,
      ),
    )
    const backend = await manager.spawn(
      'convex-backend',
      bun('--no-env-file', '-e', service('backend', 'SIGINT')),
      { shutdown: { order: 1, signal: 'SIGINT', leaderOnly: true } },
    )
    const sidecar = await manager.spawn(
      'sidecar',
      bun('--no-env-file', '-e', service('sidecar', 'SIGTERM')),
      { shutdown: { order: 2, leaderOnly: true } },
    )
    const children = [frontend, backend, sidecar]
    await Promise.all(children.map((child) => child.waitForLine('ready', 3000)))

    const watching = manager.waitForAnyExit(children)
    const stopping = manager.stopAll()
    expect(manager.stopAll()).toBe(stopping)
    await Promise.all([watching, stopping])

    const order = await readFile(join(root, 'shutdown-order'), 'utf8')
    expect(order.trim().split('\n')).toEqual([
      'frontend worker',
      'backend',
      'sidecar',
    ])
    expect(await Promise.all(children.map((child) => child.exited))).toEqual([
      0,
      0,
      0,
    ])
  },
)

test.skipIf(process.platform === 'win32')(
  'reports an unexpected exit while a worker still holds the output pipe',
  async () => {
    const worker = bun(
      '--no-env-file',
      '-e',
      `${service('worker', 'SIGTERM')}
       process.send('ready')`,
    )
    const frontend = await manager.spawn(
      'vite-dev',
      bun(
        '--no-env-file',
        '-e',
        `const worker = Bun.spawn(${JSON.stringify(worker)}, {
           stdout: 'inherit',
           ipc: () => process.exit(130),
         })
         await worker.exited`,
      ),
    )
    await expect(manager.waitForAnyExit([frontend])).rejects.toThrow(
      'vite-dev exited with code 130',
    )
    await manager.stopAll()
    expect(await readFile(join(root, 'shutdown-order'), 'utf8')).toBe(
      'worker\n',
    )
  },
)

test.skipIf(process.platform === 'win32')(
  'force stops a server that ignores the graceful shutdown signal',
  async () => {
    const stubborn = await manager.spawn(
      'stubborn-server',
      bun(
        '--no-env-file',
        '-e',
        `process.on('SIGTERM', () => {})
         setInterval(() => {}, 1000)
         console.log('ready')`,
      ),
    )
    await stubborn.waitForLine('ready', 3000)
    await manager.stopAll()
    expect(await stubborn.exited).toBe(137)
  },
  15_000,
)

test.skipIf(process.platform === 'win32')(
  'stops parallel processes alongside ordered phases without blocking backend drain',
  async () => {
    const slowUi = await manager.spawn(
      'convex-dashboard',
      bun(
        '--no-env-file',
        '-e',
        `import { appendFileSync } from 'node:fs'
         process.on('SIGTERM', () => {
           setTimeout(() => {
             appendFileSync('shutdown-order', 'dashboard\\n')
             process.exit(0)
           }, 300)
         })
         setInterval(() => {}, 1000)
         console.log('ready')`,
      ),
      { shutdown: { parallel: true } },
    )
    const frontend = await manager.spawn(
      'vite-dev',
      bun('--no-env-file', '-e', service('frontend', 'SIGTERM')),
    )
    const backend = await manager.spawn(
      'convex-backend',
      bun('--no-env-file', '-e', service('backend', 'SIGINT')),
      { shutdown: { order: 1, signal: 'SIGINT', leaderOnly: true } },
    )
    const sidecar = await manager.spawn(
      'sidecar',
      bun('--no-env-file', '-e', service('sidecar', 'SIGTERM')),
      { shutdown: { order: 2, leaderOnly: true } },
    )
    const children = [slowUi, frontend, backend, sidecar]
    await Promise.all(children.map((child) => child.waitForLine('ready', 3000)))

    await manager.stopAll()

    const order = (await readFile(join(root, 'shutdown-order'), 'utf8'))
      .trim()
      .split('\n')
    expect(order).toEqual(['frontend', 'backend', 'sidecar', 'dashboard'])
  },
)

test.skipIf(process.platform === 'win32')(
  'reaps a lingering descendant holding stdout open after a leaderOnly process exits',
  async () => {
    const holder = bun(
      '--no-env-file',
      '-e',
      `setInterval(() => {}, 1000)
       console.log('holder-ready')`,
    )
    const backend = await manager.spawn(
      'convex-backend',
      bun(
        '--no-env-file',
        '-e',
        `Bun.spawn(${JSON.stringify(holder)}, { stdout: 'inherit' })
         process.on('SIGINT', () => process.exit(0))
         setInterval(() => {}, 1000)`,
      ),
      { shutdown: { order: 1, signal: 'SIGINT', leaderOnly: true } },
    )
    await backend.waitForLine('holder-ready', 3000)

    const started = performance.now()
    await manager.stopAll()
    expect(performance.now() - started).toBeLessThan(3000)
    expect(await backend.exited).toBe(0)
  },
)

test('filters only expected Convex drain messages during shutdown', () => {
  const options = {
    filterLogs: true,
    mode: 'dev',
    name: 'convex-backend',
    shuttingDown: true,
  } as const
  const prefix =
    '2026-11-07T15:32:14.856225Z ERROR common::errors: Caught operational error (RUST_BACKTRACE=1 RUST_LOG=info,common::errors=debug for full trace): '
  const retry = "Your request couldn't be completed. Try again later."
  const database = `${prefix}${retry}: Database Shutting Down`
  const longPoll = `${prefix}Shutting down long poll request: ${retry}`

  expect(shouldSuppressLogLine(database, options)).toBe(true)
  expect(shouldSuppressLogLine(longPoll, options)).toBe(true)
  expect(
    shouldSuppressLogLine(database, { ...options, shuttingDown: false }),
  ).toBe(false)
  expect(
    shouldSuppressLogLine(database, { ...options, filterLogs: false }),
  ).toBe(false)
  expect(shouldSuppressLogLine(database, { ...options, name: 'sidecar' })).toBe(
    false,
  )
  expect(
    shouldSuppressLogLine(`${prefix}${retry}: Database write failed`, options),
  ).toBe(false)
  expect(
    shouldSuppressLogLine("thread 'isolate' panicked at runtime", options),
  ).toBe(false)
})

test('filters skipped past cron runs only during Convex startup', () => {
  const options = {
    filterLogs: true,
    mode: 'dev',
    name: 'convex-backend',
    startingUp: true,
  } as const
  const skipped =
    "2026-12-17T15:48:33.326864Z ERROR application::cron_jobs: Skipping 16 run(s) of cron job 'reconcile MCP runtimes' because multiple scheduled runs are in the past"

  expect(shouldSuppressLogLine(skipped, options)).toBe(true)
  expect(
    shouldSuppressLogLine(skipped, { ...options, startingUp: false }),
  ).toBe(false)
  expect(
    shouldSuppressLogLine(skipped, { ...options, filterLogs: false }),
  ).toBe(false)
  expect(shouldSuppressLogLine(skipped, { ...options, name: 'sidecar' })).toBe(
    false,
  )
  expect(
    shouldSuppressLogLine(
      "2026-12-17T15:48:33.326864Z ERROR application::cron_jobs: Cron job 'reconcile MCP runtimes' failed",
      options,
    ),
  ).toBe(false)
})

test.if(process.platform === 'win32')(
  'hides child console windows when launched from a detached runner on Windows',
  async () => {
    const processesModule = resolve('scripts/runner/processes.ts')
    const probeScript = join(root, 'probe-windows-hide.ts')
    const reportPath = join(root, 'report.json')
    const psCheck = [
      'Add-Type -Name W -Namespace N -MemberDefinition \'[DllImport("kernel32.dll")] public static extern IntPtr GetConsoleWindow(); [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);\'',
      'Write-Output ([N.W]::IsWindowVisible([N.W]::GetConsoleWindow()))',
    ].join('; ')
    const encoded = Buffer.from(psCheck, 'utf16le').toString('base64')

    await writeFile(
      probeScript,
      `
        import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
        import { join } from 'node:path'
        import { commandResult, ProcessManager } from ${JSON.stringify(processesModule)}

        const ps = ['powershell.exe', '-NoProfile', '-EncodedCommand', ${
          JSON.stringify(encoded)
        }]
        const cmd = await commandResult(ps, { cwd: ${JSON.stringify(root)} })
        const mgr = new ProcessManager({
          cwd: ${JSON.stringify(root)},
          env: process.env,
          filterLogs: false,
          logDir: join(${JSON.stringify(root)}, 'probe-logs'),
          mode: 'start',
        })
        const child = await mgr.spawn('probe', ps)
        const exitCode = await child.exit
        await child.exited
        const logFile = readdirSync(join(${JSON.stringify(root)}, 'probe-logs'))
          .find((name) => name.includes('probe'))
        const spawnedVisible = readFileSync(join(${
          JSON.stringify(root)
        }, 'probe-logs', logFile!), 'utf8').trim()
        writeFileSync(${JSON.stringify(reportPath)}, JSON.stringify({
          commandVisible: cmd.stdout.trim(),
          spawnedVisible,
          exitCode,
        }))
      `,
    )

    // Detach like Electron's desktop runner so children without windowsHide would pop visible consoles.
    const detached = spawn(process.execPath, ['--no-env-file', probeScript], {
      cwd: root,
      detached: true,
      windowsHide: true,
      stdio: ['ignore', 'ignore', 'ignore'],
    })
    const code = await new Promise<number | null>((resolveExit, reject) => {
      detached.once('error', reject)
      detached.once('close', resolveExit)
    })
    expect(code).toBe(0)

    const report = JSON.parse(await readFile(reportPath, 'utf8')) as {
      commandVisible: string
      exitCode: number
      spawnedVisible: string
    }
    expect(report.exitCode).toBe(0)
    expect(report.commandVisible).toBe('False')
    expect(report.spawnedVisible).toContain('False')
    expect(report.spawnedVisible).not.toContain('True')
  },
  15_000,
)
