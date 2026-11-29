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
  const { stdout } = await execute(
    argv[0]!,
    ['rev-parse', '--path-format=absolute', '--show-toplevel', '--git-dir'],
    { cwd, timeout: 10000, env: { SystemRoot: process.env.SystemRoot } },
  )
  const [top, metadata] = stdout.trimEnd().split(/\r?\n/)
  if (!top || !metadata) throw new Error('Could not locate the Git worktree')
  const root = await realpath(top)
  if (!roots.some((allowed) => !isOutside(allowed, root))) {
    throw new Error('Git worktree is outside the authorized workspace')
  }
  const view = await projectDockerWorkspace(scratch, {
    roots: [root],
    readExceptions: [],
    hidden: [...hidden, await realpath(metadata)],
    writable: [],
    readonly: [],
  })
  return {
    cwd: view.staged(cwd),
    argv: [
      argv[0]!,
      '--git-dir',
      metadata,
      '--work-tree',
      view.staged(root),
      ...argv.slice(1),
    ],
  }
}
