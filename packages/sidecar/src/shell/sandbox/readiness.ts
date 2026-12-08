import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'

import { type DockerEngine, probeWindowsDocker, selectWindowsDockerFallback } from './docker-preview'
import { preparePreview } from './preview'
import { previewAvailable } from './preview-platform'
import { sandboxGit } from './system-tools'

const execute = promisify(execFile)
let readiness: Promise<boolean> | undefined
let detail: string | undefined

export function sandboxSetupDetail() {
  return detail
}

async function prepareProbeWorkspace(root: string, windows: boolean) {
  const cwd = join(root, 'workspace')
  const remote = 'https://example.invalid/sandbox-probe.git'
  await sandboxGit(root, ['init', '--template=', '--quiet', cwd])
  await mkdir(join(cwd, '.git', 'hooks'))
  await sandboxGit(cwd, [
    '-c',
    'user.name=Sandbox Probe',
    '-c',
    'user.email=probe@example.invalid',
    '-c',
    'commit.gpgsign=false',
    'commit',
    '--allow-empty',
    '--quiet',
    '-m',
    'Sandbox probe',
  ])
  await sandboxGit(cwd, ['remote', 'add', 'origin', remote])
  await sandboxGit(cwd, [
    'worktree',
    'add',
    '--quiet',
    '--detach',
    '../related',
  ])
  await sandboxGit(root, ['init', '--template=', '--quiet', 'unrelated'])
  await sandboxGit(join(root, 'unrelated'), ['remote', 'add', 'origin', remote])
  await writeFile(join(root, 'related', 'sample'), 'readable')
  await writeFile(join(root, 'related', '.gitignore'), 'protected\n')
  await writeFile(join(root, 'related', 'protected'), 'hidden')
  const outside = join(root, 'unrelated', 'sample')
  await writeFile(outside, 'hidden')
  if (windows) {
    await execute(join(process.env.SystemRoot!, 'System32', 'icacls.exe'), [
      outside,
      '/grant',
      '*S-1-15-2-1:(R)',
    ])
  }
  await writeFile(join(cwd, '.gitignore'), 'protected\n')
  await writeFile(join(cwd, 'protected'), 'hidden')
  return cwd
}

/** Qualify the actual backend against workspace and linked-worktree isolation. */
export async function probeSandbox(docker?: DockerEngine) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'corvori-probe-')))
  try {
    const windows = process.platform === 'win32' && !docker
    const cwd = await prepareProbeWorkspace(root, windows)

    // MXC can read the linked worktree without letting Git change into it.
    const gitArgs = windows ? ['--git-dir=../related/.git'] : ['-C', '../related']
    gitArgs.push('rev-parse', '--verify', 'HEAD')

    await writeFile(
      join(cwd, 'probe.cjs'),
      [
        "const fs = require('node:fs')",
        "fs.writeFileSync('probe', 'ready')",
        "const denied = fn => { try { return fn() } catch (e) { if (!['EPERM','EACCES','EROFS','ENOENT'].includes(e.code)) throw e } }",
        "if (fs.readFileSync('../related/sample', 'utf8') !== 'readable') process.exitCode = 1",
        "denied(() => { fs.writeFileSync('../related/sample', 'changed'); process.exitCode = 1 })",
        "if (denied(() => fs.readFileSync('../unrelated/sample', 'utf8')) === 'hidden') process.exitCode = 1",
        "if (denied(() => fs.readFileSync('protected','utf8')) === 'hidden') process.exitCode = 1",
        "if (denied(() => fs.readFileSync('../related/protected','utf8')) === 'hidden') process.exitCode = 1",
        `const git = require('node:child_process').execFileSync('git', ${JSON.stringify(gitArgs)}, { encoding: 'utf8' })`,
        'if (!/^[a-f0-9]{40,64}$/.test(git.trim())) process.exitCode = 1',
        "process.stdout.write(fs.readFileSync('probe'))",
      ].join('\n'),
    )

    const job = await preparePreview(
      {
        sessionId: 'probe',
        workspaceId: 'probe',
        projectRoots: [cwd],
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
    return await probeSandbox()
  } catch (error) {
    if (process.platform !== 'win32') throw error
    nativeDetail = error instanceof Error
      ? error.message
      : 'native startup failed'
  }
  const config = await mkdtemp(join(tmpdir(), 'corvori-docker-'))
  try {
    const docker = await probeWindowsDocker(config)
    await probeSandbox(docker)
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
