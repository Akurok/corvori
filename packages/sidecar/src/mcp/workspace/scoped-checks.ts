import { isSessionDirOperand } from '@cv/core/shell/session-dir'
import type { FolderWorkspace } from '@cv/core/types/workspace'
import type { PathCheckResult } from '@cv/core/workspace/path-policy'
import { assertPersonalScope } from '@cv/core/workspace/personal'
import { parseScopedPath, scopedDisplayPath } from '@cv/core/workspace/scoped-path'

import { inspectShellDirectory, resolveShellSessionRoot } from '../../shell/directory'
import { canBindSessionDir } from '../../shell/system-shell'
import { checkPaths } from './check-paths'
import { selectFileToolScope } from './file-path'
import { assertInside } from './paths'
import { requireWorkspace } from './resolve-workspace'

type CheckInput = {
  sessionId: string
  workspaceId: string
  workspace?: FolderWorkspace
  paths: string[]
  allowedPaths?: string[]
  literal?: boolean
  fileLoop?: true
  sessionPaths?: string[]
  shell?: string
  cwd?: string
}

/** Checks file prefixes or ordinary shell operands using their actual execution base. */
export async function checkScopedPaths(
  input: CheckInput,
): Promise<PathCheckResult> {
  if (
    input.sessionPaths?.length && (input.cwd === undefined || input.literal)
  ) {
    throw new Error('Session operands require a shell path check')
  }
  if (input.cwd !== undefined) return checkShellPaths(input)
  const result: PathCheckResult = {
    complete: true,
    resolved: [],
    uncovered: [],
  }
  for (const filePath of input.paths) {
    appendResult(result, await checkFilePath(input, filePath))
  }
  return result
}

async function checkFilePath(input: CheckInput, candidate: string) {
  const { workspace: selected, filePath } = selectFileToolScope({
    workspace: input.workspace,
    filePath: candidate,
  })
  const workspace = await requireWorkspace(
    input.sessionId,
    input.workspaceId,
    selected,
  )
  const parsed = parseScopedPath(filePath)
  const checked = await checkPaths(
    workspace.root,
    { ...input, paths: [parsed.path] },
    workspace.roots,
    workspace.grantRoot,
  )
  const canonical = canonicalGrants(checked)
  for (const item of checked.resolved) {
    if (parsed.explicit) assertInside(workspace.root, item.absolutePath)
    if (input.literal) assertPersonalScope(selected, item.absolutePath)
    item.path = scopedDisplayPath(filePath, item.path)
  }
  return canonical
}

async function checkShellPaths(input: CheckInput) {
  // Inspection must report an unapproved external cwd rather than reject it
  const directory = await inspectShellDirectory({
    ...input,
    allowedPaths: [...(input.allowedPaths ?? []), input.cwd!],
  })

  // The installation's ignore rules can cover the managed session root itself.
  const isSessionRoot = directory.cwd === directory.root
    && parseScopedPath(input.cwd!).scope === 'session'
  const cwdResult = await checkPaths(
    directory.root,
    {
      paths: [directory.cwd],
      allowedPaths: input.allowedPaths,
      literal: isSessionRoot,
    },
    directory.roots,
    directory.grantRoot,
  )
  const operands = await checkPaths(
    directory.cwd,
    input,
    directory.roots,
    directory.grantRoot,
  )
  const result = canonicalGrants(cwdResult)
  appendResult(result, canonicalGrants(operands))
  if (input.sessionPaths?.length) {
    const sessionResult = await checkSessionOperands(
      input,
      input.sessionPaths,
      directory.grantRoot,
    )
    appendResult(result, canonicalGrants(sessionResult))
  }
  return result
}

async function checkSessionOperands(
  input: CheckInput,
  paths: string[],
  grantRoot: string,
) {
  if (
    !canBindSessionDir(input.shell)
    || paths.some((path) => !isSessionDirOperand(path))
  ) {
    throw new Error('Session operands cannot be resolved for this command')
  }
  const root = await resolveShellSessionRoot(input)
  if (!root) throw new Error('Session directory is not available')
  return checkPaths(
    root,
    { paths, allowedPaths: input.allowedPaths, quoted: true },
    [root],
    grantRoot,
  )
}

function canonicalGrants(result: PathCheckResult): PathCheckResult {
  const { resolved, uncovered } = result
  return {
    ...result,
    uncovered: uncovered.map(
      (value) =>
        resolved.find((item) => item.path === value)?.absolutePath ?? value,
    ),
  }
}

function appendResult(target: PathCheckResult, source: PathCheckResult) {
  target.complete &&= source.complete
  target.resolved.push(...source.resolved)
  target.uncovered = [...new Set([...target.uncovered, ...source.uncovered])]
}
