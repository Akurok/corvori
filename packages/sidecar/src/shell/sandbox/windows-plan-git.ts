import { execFile } from 'node:child_process'
import { realpath } from 'node:fs/promises'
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

  const worktree = view.staged(root)
  return {
    cwd: view.staged(cwd),
    stagedRoot: worktree,
    argv: [
      argv[0]!,
      '--git-dir',
      metadata,
      '--work-tree',
      worktree,
      ...argv.slice(1),
    ],
  }
}
