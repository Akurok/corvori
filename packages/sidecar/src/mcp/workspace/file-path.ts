import type { FolderWorkspace } from '@cv/core/types/workspace'
import { defaultsToSessionDirectory, isRelativeFilePath, selectFileWorkspace } from '@cv/core/workspace/personal'
import { parseScopedPath, scopedDisplayPath } from '@cv/core/workspace/scoped-path'
import { isAbsolute } from 'node:path'

import { assertPlainPath } from '../../agent-files/storage'
import { resolveToolPath } from './access'
import { assertInside, expandHome } from './paths'

type FileToolInput = {
  workspace?: FolderWorkspace
  filePath: string
}

/** Resolves the file scope for execution, previews, and path approvals. */
export function selectFileToolScope<T extends FileToolInput>(input: T): T {
  const { workspace, filePath } = input
  if (!workspace) return input

  if (workspace.agentOnly && workspace.agentHome && isAbsolute(filePath)) {
    // Keep the path unprefixed so normal external path approvals apply.
    return { ...input, workspace: selectFileWorkspace(workspace, 'agent://') }
  }

  const scopedPath = defaultFilePath(workspace, filePath)
  return {
    ...input,
    filePath: scopedPath,
    workspace: selectFileWorkspace(workspace, scopedPath),
  }
}

function defaultFilePath(workspace: FolderWorkspace, filePath: string) {
  const { explicit, path } = parseScopedPath(filePath)
  if (explicit || !isRelativeFilePath(path)) return filePath
  if (defaultsToSessionDirectory(workspace)) return `session://${path}`
  if (workspace.agentOnly && workspace.agentHome) return `agent://${path}`
  return filePath
}

/** Resolves a file prefix and enforces its boundary after symlink resolution. */
export async function resolveFileToolPath(
  root: string,
  input: string,
  allowedPaths?: string[],
  roots?: string[],
  grantRoot?: string,
  allowOutsideWorkspace = false,
) {
  const parsed = parseScopedPath(input)
  const target = await resolveToolPath(
    root,
    expandHome(parsed.path),
    allowedPaths,
    roots,
    grantRoot,
    allowOutsideWorkspace,
  )
  if (parsed.explicit) assertInside(root, target.absolutePath)
  if (parsed.scope === 'session') await assertPlainPath(target.absolutePath)
  return {
    ...target,
    relativePath: scopedDisplayPath(input, target.relativePath),
  }
}
