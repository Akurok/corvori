import { capturedByDirectory, captureScopes } from './group'
import { type CheckpointScope, overlaps } from './scope'
import { sameFile } from './snapshot'
import type { CheckpointStorage } from './storage'
import type { CaptureGroup, FileState } from './types'

export const CONCURRENT_OVERLAP_ISSUE =
  'Another turn modified files in this workspace concurrently; changes may overlap.'

export type FileTransition = {
  target: string
  before?: FileState
  after?: FileState
}

/** Advances untouched baselines of other active groups when another writer mutates a file. */
export async function forwardGroupChanges(
  storage: CheckpointStorage,
  groups: Map<string, CaptureGroup>,
  ownerGroupId: string | null,
  changes: FileTransition[],
) {
  if (!changes.length) return
  let ownerOverlap = false
  for (const other of groups.values()) {
    if (other.released || other.id === ownerGroupId) continue
    const outcome = applyForwarding(other, changes)
    if (outcome.overlap) ownerOverlap = true
    if (outcome.dirty) await storage.save('groups', other.id, other)
  }

  if (!ownerOverlap || !ownerGroupId) return
  const owner = groups.get(ownerGroupId)
  if (owner && !owner.released && addIssue(owner, CONCURRENT_OVERLAP_ISSUE)) {
    await storage.save('groups', owner.id, owner)
  }
}

/** Flags overlapping active groups when a direct shell command runs concurrently. */
export async function markConcurrentShellOverlap(
  storage: CheckpointStorage,
  groups: Map<string, CaptureGroup>,
  ownerGroupId: string | null,
  scopes: CheckpointScope[],
) {
  if (!scopes.length) return
  let overlapped = false
  for (const other of groups.values()) {
    if (other.released || other.id === ownerGroupId) continue
    if (!overlaps(captureScopes(other), scopes)) continue
    overlapped = true
    if (!other.concurrentShellOverlap) {
      other.concurrentShellOverlap = true
      await storage.save('groups', other.id, other)
    }
  }
  if (!overlapped || !ownerGroupId) return
  const owner = groups.get(ownerGroupId)
  if (owner && !owner.released && !owner.concurrentShellOverlap) {
    owner.concurrentShellOverlap = true
    await storage.save('groups', owner.id, owner)
  }
}

function applyForwarding(group: CaptureGroup, changes: FileTransition[]) {
  let dirty = false
  let overlap = false
  for (const { target, before, after } of changes) {
    const covered = capturedByDirectory(group, target)
      || group.explicit.includes(target)
      || target in group.baseline
    if (!covered) continue

    const explicit = group.explicit.includes(target)
    if (!explicit && sameFile(group.baseline[target], after)) continue
    if (!explicit && sameFile(group.baseline[target], before)) {
      if (after) group.baseline[target] = after
      else delete group.baseline[target]
      dirty = true
      continue
    }

    overlap = true
    if (addIssue(group, CONCURRENT_OVERLAP_ISSUE)) dirty = true
  }
  return { dirty, overlap }
}

function addIssue(group: CaptureGroup, issue: string) {
  if (group.issues.includes(issue)) return false
  group.issues.push(issue)
  return true
}
