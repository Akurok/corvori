import { existsSync } from 'node:fs'
import { mkdtemp, readdir, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { createInterface } from 'node:readline/promises'

import { ensureConvexBinaries } from './runner/binaries'
import { checkCompatibility } from './runner/compatibility'
import { getConfig, profileFor, projectRoot, type RunnerConfig } from './runner/config'
import { deriveAdminKey, startBackend } from './runner/convex'
import { loadEnvFile } from './runner/env-file'
import { lockProfile, type ProfileLock } from './runner/lock'
import { assertPorts } from './runner/ports'
import { ProcessManager } from './runner/processes'
import { rebuildDataDirectory } from './runner/prune-data'

// This script prunes Convex's old data accumulated after every push. The flow:
// - Export a snapshot from the current `.data` folder
// - Rename `.data` to `.data.bak(-1,2..)`
// - Copy non-Convex application files, including `sidecar`, into fresh `.data`
// - In a fresh `.data`, deploy functions once (a single current module set)
// - Import the snapshot

const READY_TIMEOUT_MS = 60_000
const DOWN_TIMEOUT_MS = 30_000

export async function pruneDeployment(args: string[]) {
  const skipConfirm = args.includes('--yes') || args.includes('-y')

  const mode = args.includes('--dev') ? 'dev' : 'start'
  await loadEnvFile(profileFor(mode).envFile)
  const config = getConfig(mode)
  config.convexInterface = '127.0.0.1'
  console.log('Pruning ' + config.dataDir)
  const lock = lockProfile(config.dataDir)
  try {
    checkCompatibility(config)
    await assertPorts(config, true)
    await prune(config, skipConfirm, lock)
  } finally {
    lock.release()
  }
}
async function prune(config: RunnerConfig, skipConfirm: boolean, lock: ProfileLock) {
  process.env.RUST_LOG = 'error'
  await ensureConvexBinaries(config)

  if (!existsSync(config.dataDir)) {
    throw new Error(`No data directory at ${rel(config.dataDir)}; nothing to compact.`) // prettier-ignore
  }
  if (!config.instanceSecret) {
    throw new Error(
      'INSTANCE_SECRET is missing from the environment/.env.local.',
    )
  }
  const adminKey = config.convexSelfHostedAdminKey
    ?? (await deriveAdminKey(config, config.instanceSecret)) // prettier-ignore
  const before = await dirSize(join(config.dataDir, 'storage'))
  const beforeModules = await dirSize(
    join(config.dataDir, 'storage', 'modules'),
  )

  console.log(
    `Storage before: ${formatBytes(before)} total, ${
      formatBytes(beforeModules)
    } in modules.`,
  )
  if (!(await confirm(skipConfirm))) {
    console.log('Aborted.')
    return
  }

  const tmp = await mkdtemp(join(tmpdir(), 'chat-prune-'))
  const snapshot = join(tmp, 'snapshot.zip')
  try {
    await exportSnapshot(config, adminKey, snapshot, lock)
    await rebuildFromSnapshot(config, adminKey, snapshot, lock)
  } finally {
    await rm(tmp, { recursive: true, force: true })
  }

  const after = await dirSize(join(config.dataDir, 'storage'))
  console.log(
    `\nDone. Storage: ${formatBytes(before)} -> ${formatBytes(after)} `
      + `(reclaimed ${formatBytes(before - after)}).`,
  )
}

async function exportSnapshot(
  config: RunnerConfig,
  adminKey: string,
  snapshot: string,
  lock: ProfileLock,
) {
  console.log('\nExporting snapshot...')
  await withBackend(config, lock, async () => {
    await runConvex(config, adminKey, [
      'export',
      '--include-file-storage',
      '--path',
      snapshot,
    ])
  })
}

async function rebuildFromSnapshot(
  config: RunnerConfig,
  adminKey: string,
  snapshot: string,
  lock: ProfileLock,
) {
  const backup = await rebuildDataDirectory(config.dataDir, async () => {
    await withBackend(config, lock, async () => {
      // Deploy first to avoid table number collisions
      console.log('Deploying functions to install schema and components...')
      await runConvex(config, adminKey, [
        'deploy',
        '--typecheck',
        'disable',
        '--codegen',
        'disable',
      ])
      console.log('Importing snapshot...')
      await runConvex(config, adminKey, ['import', '--replace-all', '--yes', snapshot]) // prettier-ignore
    })
  })
  console.log(`\nBacked up ${rel(config.dataDir)} -> ${rel(backup)}`)
}

async function withBackend(
  config: RunnerConfig,
  lock: ProfileLock,
  fn: () => Promise<void>,
) {
  const manager = new ProcessManager({
    cwd: config.projectRoot,
    env: process.env,
    filterLogs: true,
    logDir: config.logDir,
    mode: config.mode,
    track: lock.track,
  })
  try {
    await startBackend(manager, config, READY_TIMEOUT_MS)
    await waitForBackend(config.convexInternalUrl, true, READY_TIMEOUT_MS)
    await fn()
  } finally {
    await manager.stopAll()
    await waitForBackend(config.convexInternalUrl, false, DOWN_TIMEOUT_MS)
  }
}

async function runConvex(
  config: RunnerConfig,
  adminKey: string,
  convexArgs: string[],
) {
  const proc = Bun.spawn({
    cmd: [
      config.nodeBinary,
      join(config.projectRoot, 'node_modules/convex/bin/main.js'),
      ...convexArgs,
      '--url',
      config.convexInternalUrl,
      '--admin-key',
      adminKey,
    ],
    cwd: config.convexRoot,
    stdout: 'inherit',
    stderr: 'inherit',
  })
  const code = await proc.exited
  if (code !== 0) {
    throw new Error(`convex ${convexArgs[0]} exited with code ${code}`)
  }
}

async function isBackendUp(url: string) {
  return isServiceUp(`${url}/version`)
}

async function isServiceUp(url: string) {
  try {
    return (await fetch(url)).ok
  } catch {
    return false
  }
}

async function waitForBackend(url: string, wantUp: boolean, timeoutMs: number) {
  const startedAt = Date.now()
  while (Date.now() - startedAt < timeoutMs) {
    if ((await isBackendUp(url)) === wantUp) return
    await Bun.sleep(500)
  }
  throw new Error(
    `Timed out waiting for backend at ${url} to be ${wantUp ? 'ready' : 'stopped'}.`, // prettier-ignore
  )
}

async function confirm(skip: boolean) {
  if (skip) return true
  if (!process.stdin.isTTY) {
    throw new Error('Refusing to run non-interactively without --yes.')
  }
  const rl = createInterface({ input: process.stdin, output: process.stdout })
  try {
    const answer = await rl.question('Proceed with prune? [y/N] ')
    return /^y(es)?$/i.test(answer.trim())
  } finally {
    rl.close()
    // readline keeps stdin referenced. Unref so it can't hold the loop open.
    process.stdin.unref()
  }
}

async function dirSize(path: string) {
  if (!existsSync(path)) return 0

  let total = 0
  for (const entry of await readdir(path, { withFileTypes: true })) {
    const child = join(path, entry.name)
    if (entry.isDirectory()) total += await dirSize(child)
    else if (entry.isFile()) total += (await stat(child)).size
  }
  return total
}

function formatBytes(bytes: number) {
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  let value = Math.abs(bytes)
  let unit = 0
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024
    unit++
  }
  const sign = bytes < 0 ? '-' : ''
  return `${sign}${value.toFixed(unit === 0 ? 0 : 1)} ${units[unit]}`
}

function rel(path: string) {
  return relative(projectRoot, path) || path
}

try {
  await pruneDeployment(process.argv.slice(2))
  process.exit(0)
} catch (error) {
  console.error(error instanceof Error ? error.message : error)
  process.exit(1)
}
