import { execFile } from 'node:child_process'
import { readdir, realpath } from 'node:fs/promises'
import { basename, isAbsolute, join, resolve, sep } from 'node:path'
import { promisify } from 'node:util'

import { systemTools } from './system-tools'

const execute = promisify(execFile)
const dependencies = new Set(['node_modules', '.venv'])
const WALK_CONCURRENCY = 24

type EmptyRepoSource = string | (() => Promise<string>)

function resolveEmptyRepo(source: EmptyRepoSource): Promise<string> | string {
  return typeof source === 'function' ? source() : source
}

/** Resolve Git's effective exclusions immediately before preparing a job. */
export async function snapshotGitPaths(
  directory: string,
  emptyRepo?: EmptyRepoSource,
  isolatedRoots: readonly string[] = [],
) {
  const root = await realpath(directory)
  const hidden = new Set<string>()
  const readOnly = new Set<string>()
  let gitArgs: string[] = []

  if (emptyRepo) {
    const { git } = await systemTools()
    try {
      const { stdout } = await execute(git, ['rev-parse', '--show-toplevel'], {
        cwd: root,
        env: { ...process.env, LC_ALL: 'C' },
        timeout: 10000,
      })
      const repositoryRoot = resolve(stdout.replace(/\r?\n$/, ''))
      if (isolatedRoots.includes(root) && repositoryRoot !== root) {
        // Use the selected root's ignore rules instead of its parent's Git index.
        gitArgs = ['--git-dir', await resolveEmptyRepo(emptyRepo), '--work-tree', root]
      }
    } catch (error) { // dprint-ignore
      if (!(error as { stderr?: string }).stderr?.includes('not a git repository')) {
        throw error
      }
      gitArgs = ['--git-dir', await resolveEmptyRepo(emptyRepo), '--work-tree', root]
    }
  }

  await addIgnoredPaths(root, hidden, readOnly, gitArgs)
  await collectProtectedEntries(root, hidden, readOnly)

  return {
    hidden: [...hidden],
    readOnly: [...readOnly],
  }
}

async function addIgnoredPaths(
  root: string,
  hidden: Set<string>,
  readOnly: Set<string>,
  gitArgs: string[] = [],
) {
  const { git } = await systemTools()

  const { stdout } = await execute(
    git,
    [
      ...gitArgs,
      '-c',
      'core.fsmonitor=false',
      '-c',
      'core.untrackedCache=false',
      'ls-files',
      '--others',
      '--ignored',
      '--exclude-standard',
      '--directory',
      '-z',
    ],
    {
      cwd: root,
      env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' },
      maxBuffer: 16 * 1024 * 1024,
      encoding: 'buffer',
      timeout: 30_000,
    },
  )

  const names = new TextDecoder('utf-8', {
    fatal: true,
    ignoreBOM: true,
  }).decode(stdout)

  const rootPrefix = root.endsWith(sep) ? root : root + sep
  for (const name of names.split('\0')) {
    if (!name) continue
    const entry = resolve(root, name)
    if (!entry.startsWith(rootPrefix)) {
      throw new Error('Git returned an ignored path outside the workspace')
    }
    if (name.endsWith('/') && dependencies.has(basename(entry))) {
      readOnly.add(entry)
    } else {
      hidden.add(entry)
    }
  }
}

/** Locate both the worktree index and the shared repository behind a .git file. */
async function addLinkedMetadata(directory: string, readOnly: Set<string>) {
  const { git } = await systemTools()

  const { stdout } = await execute(
    git,
    ['rev-parse', '--path-format=absolute', '--git-dir', '--git-common-dir'],
    { cwd: directory, timeout: 10_000 },
  )

  const paths = stdout.replace(/\r?\n$/, '').split(/\r?\n/)
  if (paths.length !== 2 || !paths.every(isAbsolute)) {
    throw new Error('Could not identify linked Git metadata')
  }

  for (const path of paths) {
    readOnly.add(await realpath(path))
  }
}

/** Skip ignored trees, dependency contents, and directory links during discovery. */
async function collectProtectedEntries(
  root: string,
  hidden: Set<string>,
  readOnly: Set<string>,
) {
  const queue = [root]
  let active = 0
  let failed = false

  await new Promise<void>((resolveWalk, rejectWalk) => {
    const fail = (error: unknown) => {
      if (failed) return
      failed = true
      rejectWalk(error)
    }

    const schedule = () => {
      if (failed) return
      while (active < WALK_CONCURRENCY && queue.length > 0) {
        const directory = queue.pop()!
        active++
        void visitProtectedDirectory(directory, root, hidden, readOnly, queue)
          .then(
            () => {
              active--
              if (failed) return
              if (queue.length > 0) schedule()
              else if (active === 0) resolveWalk()
            },
            fail,
          )
      }
    }

    schedule()
  })
}

async function visitProtectedDirectory(
  directory: string,
  root: string,
  hidden: Set<string>,
  readOnly: Set<string>,
  queue: string[],
) {
  const entries = await readdir(directory, { withFileTypes: true })
  const metadata = entries.find((entry) => entry.name === '.git')
  if (metadata) {
    const gitTasks: Promise<void>[] = []
    if (directory !== root) {
      gitTasks.push(addIgnoredPaths(directory, hidden, readOnly))
    }
    if (!metadata.isDirectory()) {
      gitTasks.push(addLinkedMetadata(directory, readOnly))
    }
    if (gitTasks.length) await Promise.all(gitTasks)
  }
  for (const entry of entries) {
    const path = join(directory, entry.name)
    if (entry.name === '.git') {
      readOnly.add(path)
      continue
    }
    if (entry.name === '.gitignore') readOnly.add(path)
    if (!entry.isDirectory() || hidden.has(path)) continue
    if (dependencies.has(entry.name)) readOnly.add(path)
    else queue.push(path)
  }
}
