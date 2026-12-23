import type { SandboxAvailability } from '@cv/core/shell/job-protocol'
import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'

import { shellWord } from '../launch'
import { preparePreview } from './preview'
import { previewAvailable } from './preview-platform'
import { ensureSystemScratchRoot } from './private-paths'

const execute = promisify(execFile)
const retryDelay = 5_000
let readiness: Promise<SandboxAvailability> | undefined
let retryAt = 0

async function runProbe(cwd: string, root: string, args: string[]) {
  const workspace = join(root, 'workspace')
  const script = join(workspace, 'probe.cjs')
  const runtime = (process.versions.bun && process.env.NODE_BINARY) || process.execPath
  const argv = [runtime, script, ...args]
  const job = await preparePreview({
    sessionId: 'probe',
    workspaceId: 'probe',
    cwd,
    command: 'exec ' + argv.map(shellWord).join(' '),
    allowSandboxNetworkAccess: false,
  }, [workspace], { argv, useCaches: false })

  try {
    const { file, args, env } = job.prepared
    return await execute(file, args, {
      cwd: job.prepared.cwd ?? cwd,
      env,
      timeout: 15_000,
      windowsHide: true,
    })
  } finally {
    await job.cleanup()
  }
}

const probeScript = [
  "const fs = require('node:fs')",
  "const path = require('node:path')",
  'const workspace = __dirname',
  'const root = path.dirname(workspace)',
  "const outside = path.join(root, 'outside')",
  'const check = (condition, message) => { if (!condition) throw Error(message) }',
  "const denied = fn => { try { fn() } catch (e) { if (['EACCES','EPERM','EROFS','ENOENT'].includes(e.code)) return; throw e } throw Error('Expected access to be denied') }",
  "check(fs.readdirSync(outside).includes('sample'), 'External directory list failed')",
  "check(fs.readFileSync(path.join(outside, 'sample'), 'utf8') === 'external', 'External read failed')",
  "denied(() => fs.writeFileSync(path.join(outside, 'sample'), 'changed'))",
  "if (process.cwd() === outside) denied(() => fs.writeFileSync('new', 'changed'))",
  "const ignored = path.join(workspace, 'ignored')",
  "check(fs.readFileSync(path.join(ignored, 'existing'), 'utf8') === 'visible', 'Ignored file is hidden')",
  "const marker = path.join(ignored, 'marker')",
  "if (process.argv[2] === 'write') { fs.writeFileSync(marker, 'ready'); process.exit(23) }",
  "check(fs.readFileSync(marker, 'utf8') === 'ready', 'Ignored write did not persist')",
  'const secret = process.argv[3]',
  "denied(() => { if (fs.readFileSync(secret, 'utf8') === 'private') throw Error('Corvori storage is readable') })",
  "process.stdout.write('ready')",
].join('\n')

/** Qualify the packaged launcher with real reads and writes across separate jobs. */
export async function probeSandbox() {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'corvori-probe-')))
  const privateProbe = await mkdtemp(join(await ensureSystemScratchRoot(), 'probe-'))
  try {
    const cwd = join(root, 'workspace')
    const outside = join(root, 'outside')
    const ignored = join(cwd, 'ignored')
    const secret = join(privateProbe, 'secret')
    await mkdir(ignored, { recursive: true })
    await mkdir(outside)
    await Promise.all([
      writeFile(join(cwd, 'probe.cjs'), probeScript),
      writeFile(join(cwd, '.gitignore'), 'ignored/\n'),
      writeFile(join(ignored, 'existing'), 'visible'),
      writeFile(join(outside, 'sample'), 'external'),
      writeFile(secret, 'private'),
    ])
    await runProbe(cwd, root, ['write']).then(
      () => {
        throw new Error('Workspace probe did not exit with its expected error')
      },
      (error: { code?: number | string }) => {
        if (error.code !== 23) throw error
      },
    )
    const { stdout } = await runProbe(outside, root, ['read', secret])
    if (
      stdout !== 'ready' || await readFile(join(ignored, 'marker'), 'utf8') !== 'ready'
    ) {
      throw new Error('Workspace probe did not persist the ignored file')
    }
  } finally {
    await Promise.all(
      [root, privateProbe].map((path) => rm(path, { recursive: true, force: true })),
    )
  }
}

async function qualifySandbox(): Promise<SandboxAvailability> {
  if (process.platform === 'win32') {
    const { probe } = await import('@microsoft/mxc-sdk/v1')
    const facts = probe()
    if (!facts.error && facts.tier && !facts.probes.baseContainerApiPresent) {
      return {
        status: 'unsupported',
        detail: 'The Windows BaseContainer API is absent on this system',
      }
    }
  }
  await probeSandbox()
  return { status: 'available' }
}

/** Only affirmative platform evidence can activate the unsupported default. */
export function sandboxAvailability(): Promise<SandboxAvailability> {
  if (!['darwin', 'linux', 'win32'].includes(process.platform)) {
    return Promise.resolve({
      status: 'unsupported',
      detail: 'No native shell sandbox is supported on ' + process.platform,
    })
  }
  if (!previewAvailable()) {
    readiness = undefined
    return Promise.resolve({
      status: 'unavailable',
      detail: 'Packaged native sandbox helpers are unavailable',
    })
  }
  if (!readiness || (retryAt && Date.now() >= retryAt)) {
    retryAt = 0
    readiness = qualifySandbox().catch((error: unknown) => {
      retryAt = Date.now() + retryDelay
      const failure = error as { message?: string; stderr?: string }
      return {
        status: 'unavailable',
        detail:
          (failure.stderr?.trim() || failure.message || 'Sandbox startup check failed')
            .slice(0, 1800),
      }
    })
  }
  return readiness
}

export async function sandboxReady() {
  return (await sandboxAvailability()).status === 'available'
}
