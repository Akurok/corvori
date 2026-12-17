import type { FolderWorkspace } from '@cv/core/types/workspace'
import { assertPersonalScope } from '@cv/core/workspace/personal'
import path from 'node:path'

import { assertCheckpointTarget, isOutside, resolveToolPath } from '../mcp/workspace/access'
import { selectFileToolScope } from '../mcp/workspace/file-path'
import { requireWorkspace } from '../mcp/workspace/resolve-workspace'
import { sessionDirectory } from '../session-files/storage'
import { mapConcurrent, PlainPathCache } from './concurrency'
import { isFilePermissionError } from './errors'
import { captureFile, sameFile } from './snapshot'
import type { CheckpointStorage } from './storage'
import type { Checkpoint, CheckpointFile, RestoreInput } from './types'

/** Checks every candidate before any writes, keeping file permissions local. */
export async function planRestore(
  storage: CheckpointStorage,
  checkpoint: Checkpoint,
  input: RestoreInput,
) {
  const candidates = restoreCandidates(checkpoint, input.direction)
  const issues: string[] = []
  const original: CheckpointFile[] = []
  const conflicts: string[] = []
  const plainPaths = new PlainPathCache()
  for (const file of candidates) {
    try {
      const prepared = await prepareFile(storage, file, input, plainPaths)
      if (prepared) original.push(prepared)
      else conflicts.push(file.path)
    } catch (error) {
      if (!isFilePermissionError(error)) throw error
      issues.push(`${file.path}: ${String(error)}`)
    }
  }
  // Store failures must abort the operation before any workspace writes.
  const hashes = new Set<string>()
  for (const file of original) {
    if (file.before) hashes.add(file.before.hash)
    if (file.after) hashes.add(file.after.hash)
  }
  await mapConcurrent([...hashes], 32, (hash) => storage.bytes(hash))
  return { original, conflicts, issues }
}

export function restoreCandidates(
  checkpoint: Checkpoint,
  direction: RestoreInput['direction'],
) {
  const reverting = direction === 'revert'
  return checkpoint.files.filter((file) =>
    (file.reverted ?? checkpoint.publication.state === 'reverted') !== reverting
  )
}

async function prepareFile(
  storage: CheckpointStorage,
  file: CheckpointFile,
  input: RestoreInput,
  plainPaths: PlainPathCache,
) {
  await authorizeTarget(file, input)
  const current = await captureFile(storage, file.target, { plainPaths })
  const reverting = input.direction === 'revert'
  const before = reverting ? file.after : file.before
  if (!sameFile(current, before)) return undefined
  return { ...file, before, after: reverting ? file.before : file.after }
}

async function authorizeTarget(file: CheckpointFile, input: RestoreInput) {
  const personal = [input.workspace, ...(input.workspaces ?? [])].find(
    (workspace) =>
      workspace.agentHome && !isOutside(workspace.agentHome.path, file.target),
  )
  const sessionFile = input.workspace.sessionFiles
    && !isOutside(sessionDirectory(input.sessionId), file.target)
  const { workspace: selected } = selectFileToolScope({
    workspace: personal ?? input.workspace,
    filePath: personal ? 'agent://' : sessionFile ? 'session://' : file.target,
  })
  const workspace = await requireWorkspace(
    input.sessionId,
    selected.workspaceId,
    workspaceForTarget(selected, file.target),
  )
  assertPersonalScope(selected, file.target)
  const link = file.before?.symlink || file.after?.symlink
  const target = link ? path.dirname(file.target) : file.target
  await assertCheckpointTarget(
    workspace.root,
    target,
    isOutside(workspace.root, target),
  )
  await resolveToolPath(
    workspace.root,
    target,
    input.allowedPaths,
    workspace.roots,
    workspace.grantRoot,
  )
}

/** Resolves only the source needed for an in-scope target. */
function workspaceForTarget(workspace: FolderWorkspace, target: string) {
  if (workspace.fileScope === 'session') return workspace
  if (workspace.sources?.[0]?.path !== workspace.path) return workspace
  const source = workspace.sources?.find(
    (item) => !isOutside(item.path, target),
  )
  if (!source) return workspace

  return {
    ...workspace,
    path: source.path,
    sources: [source],
    approvalRoot: workspace.approvalRoot ?? workspace.path,
    agentHome: workspace.fileScope === 'agent' ? workspace.agentHome : undefined,
  }
}
