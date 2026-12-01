import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'

import { type DockerEngine, probeWindowsDocker, selectWindowsDockerFallback } from './docker-preview'
import { preparePreview } from './preview'
import { previewAvailable } from './preview-platform'

const execute = promisify(execFile)
let readiness: Promise<boolean> | undefined
let detail: string | undefined

export function sandboxSetupDetail() {
  return detail
}

/** Check scoped reads, confined writes and protected workspace contents with a real child. */
async function probe(docker?: DockerEngine) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'corvori-probe-')))
  const cwd = join(root, 'workspace')
  try {
    await mkdir(cwd)
    await writeFile(join(root, 'sibling'), 'readable')
    await writeFile(join(cwd, '.gitignore'), 'protected\n')
    await writeFile(join(cwd, 'protected'), 'hidden')
    const windows = process.platform === 'win32' && !docker

    await writeFile(
      join(cwd, 'probe.cjs'),
      [
        "const fs = require('node:fs')",
        "fs.writeFileSync('probe', 'ready')",
        "const denied = fn => { try { return fn() } catch (e) { if (!['EPERM','EACCES','EROFS','ENOENT'].includes(e.code)) throw e } }",
        docker
          ? "if (denied(() => fs.readFileSync('../sibling', 'utf8')) !== undefined) process.exitCode = 1"
          : "if (fs.readFileSync('../sibling', 'utf8') !== 'readable') process.exitCode = 1",
        "denied(() => { fs.writeFileSync('../sibling', 'changed'); process.exitCode = 1 })",
        "if (denied(() => fs.readFileSync('protected','utf8')) === 'hidden') process.exitCode = 1",
        "process.stdout.write(fs.readFileSync('probe'))",
      ].join('\n'),
    )

    const job = await preparePreview(
      {
        sessionId: 'probe',
        workspaceId: 'probe',
        cwd,
        shell: windows ? 'cmd.exe' : undefined,
        command: 'node probe.cjs',
      },
      [cwd],
      undefined,
      docker,
    )

    try {
      const { file, args, env } = job.prepared
      const { stdout } = await execute(file, args, {
        cwd: job.prepared.cwd ?? cwd,
        env,
        timeout: 15000,
      })
      if (stdout !== 'ready') {
        throw new Error('Workspace probe did not return its expected output')
      }
      if (job.publish) {
        await job.publish()
        if ((await readFile(join(cwd, 'probe'), 'utf8')) !== 'ready') {
          throw new Error('Docker sandbox could not publish its workspace edit')
        }
      }
      return true
    } finally {
      await job.cleanup()
    }
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}

async function qualifySandbox() {
  let nativeDetail: string | undefined
  try {
    return await probe()
  } catch (error) {
    if (process.platform !== 'win32') throw error
    nativeDetail = error instanceof Error
      ? error.message
      : 'native startup failed'
  }
  const config = await mkdtemp(join(tmpdir(), 'corvori-docker-'))
  try {
    const docker = await probeWindowsDocker(config)
    await probe(docker)
    selectWindowsDockerFallback(docker)
    return true
  } catch (error) {
    throw new Error(
      'MXC: ' + nativeDetail + '\nDocker: '
        + (error instanceof Error ? error.message : 'unavailable'),
      { cause: error },
    )
  } finally {
    await rm(config, { recursive: true, force: true })
  }
}

export function sandboxReady() {
  if (!previewAvailable()) {
    readiness = undefined
    detail = 'The packaged workspace sandbox is unavailable on this host'
    return Promise.resolve(false)
  }
  return (readiness ??= qualifySandbox().catch((error: unknown) => {
    // Only this fixed, credential-free startup probe can supply diagnostic output.
    detail = error instanceof Error
      ? error.message.slice(0, 1800)
      : 'Sandbox startup check failed'
    return false
  }))
}
