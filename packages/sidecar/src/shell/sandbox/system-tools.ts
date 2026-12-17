import { execFile } from 'node:child_process'
import { rmSync } from 'node:fs'
import { access, mkdtemp, realpath, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { delimiter, dirname, isAbsolute, join } from 'node:path'
import { promisify } from 'node:util'

const execute = promisify(execFile)

let tools: ReturnType<typeof findSystemTools> | undefined

/** Locate a full Python installation on the sidecar's startup PATH. */
async function windowsPython(windows: string) {
  const system = join(windows, 'System32')

  const found = await execute(join(system, 'where.exe'), ['python.exe'], {
    cwd: system,
    timeout: 3000,
  }).catch(() => undefined)

  for (const candidate of found?.stdout.trim().split(/\r?\n/) ?? []) {
    if (!isAbsolute(candidate)) continue
    const root = dirname(candidate)
    if (
      await stat(join(root, 'Lib/os.py')).then(
        (file) => file.isFile(),
        () => false,
      )
    ) {
      return realpath(root)
    }
  }
}

async function findSystemTools() {
  const fallback = {
    git: '/usr/bin/git',
    path: '/usr/bin:/bin',
    reads: [] as string[],
  }
  if (process.platform === 'win32') {
    const programs = process.env.ProgramFiles
    const windows = process.env.SystemRoot
    if (!programs || !windows) throw new Error('Missing Windows system paths')
    const gitHome = await realpath(join(programs, 'Git'))
    const git = await realpath(join(gitHome, 'cmd', 'git.exe'))
    const python = await windowsPython(windows)
    return {
      git,
      path: [dirname(git), python, join(windows, 'System32')]
        .filter(Boolean)
        .join(delimiter),
      reads: python ? [gitHome, python] : [gitHome],
    }
  }
  if (process.platform !== 'darwin') {
    return fallback
  }

  const selected = await execute('/usr/bin/xcode-select', ['-p'], {
    cwd: '/',
    env: { PATH: '/usr/bin:/bin' },
    timeout: 3000,
  }).catch(() => undefined)

  const developer = selected?.stdout.trim()
  if (!developer || !isAbsolute(developer)) return fallback

  const bin = join(developer, 'usr/bin')
  const git = await realpath(join(bin, 'git'))
  const python = await realpath(join(bin, 'python3')).catch(() => undefined)
  const reads = [git]
  if (python) {
    reads.push(python, join(developer, 'Library/Frameworks/Python3.framework'))
  }

  return {
    git,
    path: [python && dirname(python), dirname(git), fallback.path]
      .filter(Boolean)
      .join(':'),
    reads,
  }
}

/** Locate the system Git and Python runtimes without importing the user's shell environment. */
export function systemTools() {
  return (tools ??= findSystemTools())
}

/** Run sidecar-owned Git commands with a clean environment. */
export async function sandboxGit(cwd: string, args: string[]) {
  const { git } = await systemTools()
  const { stdout } = await execute(git, args, {
    cwd,
    env: {
      PATH: process.env.PATH,
      SystemRoot: process.env.SystemRoot,
      LC_ALL: 'C',
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : '/dev/null',
    },
    timeout: 10000,
  })
  return stdout
}

let sharedEmptyRepo: Promise<string> | undefined
let cleanupRegistered = false
let sharedEmptyRepoPath: string | undefined

/** Lazily create and reuse a read-only bare Git repository for non-Git ignore scans. */
export async function sharedEmptyGitRepo(): Promise<string> {
  if (sharedEmptyRepo) {
    try {
      const repo = await sharedEmptyRepo
      await access(join(repo, 'HEAD'))
      return repo
    } catch {
      sharedEmptyRepo = undefined
    }
  }

  const pending = createEmptyGitRepo()
  sharedEmptyRepo = pending
  try {
    return await pending
  } catch (error) {
    if (sharedEmptyRepo === pending) sharedEmptyRepo = undefined
    throw error
  }
}

async function createEmptyGitRepo(): Promise<string> {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'corvori-empty-git-')))
  const repo = join(dir, 'empty.git')
  await sandboxGit(dir, ['init', '--bare', '--template=', '--quiet', repo])
  sharedEmptyRepoPath = dir
  if (!cleanupRegistered) {
    cleanupRegistered = true
    process.once('exit', () => {
      if (!sharedEmptyRepoPath) return
      try {
        rmSync(sharedEmptyRepoPath, { recursive: true, force: true })
      } catch {
        // Best-effort temp cleanup on exit.
      }
    })
  }
  return repo
}
