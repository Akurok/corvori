import { readdir, readFile, realpath, stat } from 'node:fs/promises'
import { dirname, isAbsolute, join, resolve } from 'node:path'

import { isOutside } from '../../mcp/workspace/access'
import { sandboxGit } from './system-tools'

const lineBreak = /\r?\n/

export type GitWorktree = { root: string; gitDir: string; commonDir: string }

async function repository(root: string): Promise<GitWorktree | undefined> {
  const output = await sandboxGit(root, [
    'rev-parse',
    '--path-format=absolute',
    '--show-toplevel',
    '--absolute-git-dir',
    '--git-common-dir',
  ])
  const paths = output.replace(/\r?\n$/, '').split(lineBreak)
  if (paths.length !== 3 || !paths.every(isAbsolute)) return

  const [worktree, gitDir, commonDir] = await Promise.all(
    paths.map((path) => realpath(path)),
  )
  if (worktree !== root || !gitDir || !commonDir) return

  if (gitDir !== commonDir) {
    if (dirname(gitDir) !== join(commonDir, 'worktrees')) return
    const backlink = await readFile(join(gitDir, 'gitdir'), 'utf8')
    const link = join(root, '.git')
    const target = await realpath(
      resolve(gitDir, backlink.replace(/\r?\n$/, '')),
    )
    if (target !== link || !(await stat(link)).isFile()) return
  }
  return { root, gitDir, commonDir }
}

async function registeredWorktrees(source: string) {
  const anchor = await repository(source)
  if (!anchor) return []
  const output = await sandboxGit(source, ['worktree', 'list', '--porcelain', '-z'])
  const paths = output.split('\0')
    .filter((entry) => entry.startsWith('worktree '))
    .map((entry) => entry.slice('worktree '.length))

  const registered = await Promise.all(
    paths.filter(isAbsolute).map(async (path) => {
      try {
        const root = await realpath(path)
        if (root === resolve(path) && (await stat(root)).isDirectory()) {
          return await repository(root)
        }
      } catch {
        // Stale registrations confer no access.
      }
    }),
  )
  const verified = registered.filter((repo) => repo !== undefined).filter(
    (repo) => repo.commonDir === anchor.commonDir,
  )
  return verified.some((repo) => repo.root === source) ? verified : []
}

/** Discover read-only worktrees from assigned project sources. */
export async function linkedWorktrees(
  projectRoots: string[],
  hidden: string[],
) {
  const allowed = (path: string) =>
    hidden.every((entry) => isOutside(entry, path))
  const repositories = await Promise.all(
    projectRoots.map((root) => registeredWorktrees(root).catch(() => [])),
  )
  return repositories.flat().filter((repo) =>
    allowed(repo.root) && allowed(repo.commonDir)
  )
}

/** Leave separately writable descendants visible through Linux read-only mounts. */
export async function linuxWorktreeReads(
  root: string,
  writes: string[],
  hidden: string[],
): Promise<string[]> {
  const descendants = writes.filter((path) =>
    path !== root && !isOutside(root, path)
  )
  if (!descendants.length) return [root]

  const entries = await readdir(root, { withFileTypes: true })
  const reads = await Promise.all(entries.map((entry) => {
    const path = join(root, entry.name)
    if (hidden.some((deny) => !isOutside(deny, path))) return []
    if (entry.isDirectory()) {
      return linuxWorktreeReads(path, descendants, hidden)
    }
    return entry.isFile() ? [path] : []
  }))
  return reads.flat()
}
