import { execFile } from 'node:child_process'
import { mkdtemp, realpath, rm, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { promisify } from 'node:util'

import { isOutside } from '../../mcp/workspace/access'
import { projectDockerWorkspace } from './docker-projection'

const execute = promisify(execFile)

/** Work around MXC's read-only directory traversal bug using job-local scratch. */
export async function stageWindowsGitStatus(
  cwd: string,
  argv: string[],
  scratch: string,
  roots: string[],
  hidden: string[],
) {
  const result = await execute(
    argv[0]!,
    ['rev-parse', '--path-format=absolute', '--show-toplevel', '--git-dir'],
    { cwd, timeout: 10000, env: { SystemRoot: process.env.SystemRoot } },
  ).catch((error: unknown) => {
    if (
      !(error as { stderr?: string }).stderr?.includes('not a git repository')
    ) {
      throw error
    }
  })
  if (!result) return

  const [top, metadata] = result.stdout.trimEnd().split(/\r?\n/)
  if (!top || !metadata) throw new Error('Could not locate the Git worktree')

  const root = await realpath(top)
  if (!roots.some((allowed) => !isOutside(allowed, root))) return

  const view = await projectDockerWorkspace(
    scratch,
    {
      roots: [root],
      readExceptions: [],
      hidden: [...hidden, await realpath(metadata)],
      writable: [],
      readonly: [],
    },
    true,
  )

  // Git for Windows walks the parents of its cwd. A junction gives it a
  // traversable name without opening the real worktree or private service data.
  const alias = await mkdtemp(join(tmpdir(), 'corvori-git-view-'))
  const worktree = join(alias, 'worktree')
  const cleanup = () => rm(alias, { recursive: true, force: true })
  try {
    await symlink(view.staged(root), worktree, 'junction')
    return {
      cwd: join(worktree, relative(root, cwd)),
      stagedRoot: view.staged(root),
      cleanup,
      argv: [
        argv[0]!,
        '--git-dir',
        metadata,
        '--work-tree',
        worktree,
        ...argv.slice(1),
      ],
    }
  } catch (error) {
    await cleanup()
    throw error
  }
}
