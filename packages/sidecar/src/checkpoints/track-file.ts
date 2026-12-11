import type { FolderWorkspace } from '@cv/core/types/workspace'
import { assertPersonalScope } from '@cv/core/workspace/personal'

import { isOutside } from '../mcp/workspace/access'
import { capturedByDirectory, captureScopes } from './group'
import { type CheckpointScope, contains } from './scope'
import { captureFile } from './snapshot'
import type { CheckpointStorage } from './storage'
import type { CaptureGroup, FileState } from './types'

export type TrackedFile = {
  state?: FileState
  captured: boolean
}

/** Captures an explicit target before its first write, including ignored files. */
export async function trackFile(
  storage: CheckpointStorage,
  scopes: CheckpointScope[],
  group: CaptureGroup | undefined,
  target: string,
  workspace?: FolderWorkspace,
): Promise<TrackedFile> {
  if (!isOutside(storage.root, target)) {
    throw new Error('Cannot edit the checkpoint store')
  }

  if (!scopes.some((scope) => contains(scope, target))) {
    throw new Error('File is outside the checkpoint write scope')
  }

  let state: FileState | undefined
  let captured = false
  let captureError: unknown
  try {
    state = await captureFile(storage, target)
    captured = true
  } catch (error) {
    captureError = error
  }

  if (!group || group.explicit.includes(target)) return { state, captured }

  assertPersonalScope(workspace, target)

  if (!capturedByDirectory(group, target)) {
    if (captured) {
      if (!group.baseline[target] && state) group.baseline[target] = state
    } else {
      group.issues.push(`${target}: ${String(captureError)}`)
      group.unavailable = [...(group.unavailable ?? []), target]
    }
  }

  const reserved = captureScopes(group)
  if (!reserved.some((scope) => contains(scope, target))) {
    group.scopes = [...reserved, { path: target }]
  }
  const home = [workspace, ...group.participants.map((p) => p.workspace)]
    .map((context) => context?.agentHome?.path)
    .find((path) => path && !isOutside(path, target))
  if (home && !group.roots.includes(home)) group.roots.push(home)
  group.explicit.push(target)
  try {
    await storage.save('groups', group.id, group)
  } catch (error) {
    group.interrupted = true
    throw error
  }
  return { state, captured }
}
