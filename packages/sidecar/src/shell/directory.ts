import type { FolderWorkspace } from '@cv/core/types/workspace'
import { assertPersonalScope, defaultShellDirectory, selectFileWorkspace } from '@cv/core/workspace/personal'
import { stat } from 'node:fs/promises'
import { isAbsolute } from 'node:path'

import { parseScopedPath } from '@cv/core/workspace/scoped-path'
import { projectScopes } from '../checkpoints/group'
import { type CheckpointScope, pathScopes, sameScope } from '../checkpoints/scope'
import { isOutside, resolvePathGrants } from '../mcp/workspace/access'
import { resolveFileToolPath } from '../mcp/workspace/file-path'
import { requireWorkspace } from '../mcp/workspace/resolve-workspace'
import { ensureSessionDirectory, sessionDirectory } from '../session-files/storage'

export type ShellDirectoryInput = {
  sessionId: string
  workspaceId: string
  workspace?: FolderWorkspace
  cwd?: string
  allowedPaths?: string[]
}

/** Resolves execution and approval bases without changing project source authority. */
export async function inspectShellDirectory(input: ShellDirectoryInput) {
  const path = input.cwd ?? defaultShellDirectory(input.workspace)
  const context = input.workspace
  // Keep absolute references to the managed session root in session scope.
  const fromSession = context?.sessionFiles && !parseScopedPath(path).explicit
    && (context.agentOnly
      || (isAbsolute(path) && path === sessionDirectory(input.sessionId)))
  const selected = context
    ? selectFileWorkspace(context, fromSession ? 'session://' : path)
    : undefined
  const workspace = await requireWorkspace(
    input.sessionId,
    input.workspaceId,
    selected,
  )
  const target = await resolveFileToolPath(
    workspace.root,
    path,
    input.allowedPaths,
    workspace.roots,
    workspace.grantRoot,
  )
  assertPersonalScope(selected, target.absolutePath)
  if (!(await stat(target.absolutePath)).isDirectory()) {
    throw new Error('Shell cwd is not a directory')
  }
  return {
    ...workspace,
    cwd: target.absolutePath,
    isSessionRoot: selected?.fileScope === 'session'
      && target.absolutePath === workspace.root,
  }
}

/** Collect trusted shell authority independently from the selected cwd. */
export async function sandboxDirectoryScope(
  input: ShellDirectoryInput,
  directory: Awaited<ReturnType<typeof inspectShellDirectory>>,
) {
  const workspace = input.workspace
  const projectRoots = workspace?.agentOnly || workspace?.sessionOnly
    ? []
    : workspace?.sources?.map((source) => source.path)
  const grants = await resolvePathGrants(
    directory.grantRoot,
    input.allowedPaths ?? [],
  )
  return {
    projectRoots,
    grantedPaths: grants.map((grant) => grant.absolutePath),
  }
}

/** Revalidates the selected directory immediately before starting a shell. */
export async function resolveShellDirectory(input: ShellDirectoryInput) {
  const directory = await inspectShellDirectory(input)
  return {
    ...directory,
    environment: {
      SESSION_DIR: await resolveShellSessionRoot(input),
      AGENT_DIR: input.workspace?.agentHome?.path,
      WORKSPACE_DIR: input.workspace?.agentOnly || input.workspace?.sessionOnly
        ? undefined
        : input.workspace?.path,
    },
  }
}

/** Coordinates shell writers using the same exclusions as project capture. */
export function shellWriteScopes(
  roots: string[],
  environment: { SESSION_DIR?: string; AGENT_DIR?: string },
  grants: string[],
): CheckpointScope[] {
  const personal = [environment.SESSION_DIR, environment.AGENT_DIR]
  const scopes = [
    ...[...new Set(roots)].flatMap((root) =>
      personal.some((dir) => dir && !isOutside(dir, root))
        ? [{ path: root }]
        : projectScopes([root], environment.AGENT_DIR)
    ),
    ...pathScopes([...new Set(grants)]),
  ]
  return scopes.filter((scope, index) =>
    scopes.findIndex((other) => sameScope(other, scope)) === index
  )
}

/** Resolve the managed session root shared by shell execution and path checks. */
export async function resolveShellSessionRoot(
  input: Pick<ShellDirectoryInput, 'sessionId' | 'workspace'>,
) {
  if (input.workspace?.sessionFiles) {
    return ensureSessionDirectory(input.sessionId)
  }
}
