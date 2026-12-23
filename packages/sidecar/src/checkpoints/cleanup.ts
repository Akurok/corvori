import { mapConcurrent } from './concurrency'
import { collectBlobs } from './group'
import type { CheckpointStorage } from './storage'
import type { CaptureGroup, Checkpoint } from './types'

const REMOVE_CONCURRENCY = 32

/** Removes a session's records while capture and restore operations are idle. */
export async function removeSessionCheckpoints(
  storage: CheckpointStorage,
  groups: Map<string, CaptureGroup>,
  sessionId: string,
  hasJobs: (group: CaptureGroup) => Promise<boolean>,
) {
  const owned = [...groups.values()].filter(
    (group) => group.sessionId === sessionId,
  )
  const running = await Promise.all(owned.map(hasJobs))
  if (running.some(Boolean)) {
    throw new Error('Waiting for background jobs to stop')
  }

  for (const group of owned) groups.delete(group.id)
  const [diskGroups, allCheckpoints] = await Promise.all([
    storage.records<CaptureGroup>('groups'),
    storage.records<Checkpoint>('checkpoints'),
  ])

  const groupIds = new Set(owned.map((group) => group.id))
  for (const group of diskGroups) {
    if (group.sessionId === sessionId) groupIds.add(group.id)
  }

  const removedCheckpoints: Checkpoint[] = []
  const retainedCheckpoints: Checkpoint[] = []
  for (const checkpoint of allCheckpoints) {
    if (checkpoint.sessionId === sessionId) removedCheckpoints.push(checkpoint)
    else retainedCheckpoints.push(checkpoint)
  }

  await Promise.all([
    mapConcurrent([...groupIds], REMOVE_CONCURRENCY,
      (id) => storage.remove('groups', id)),
    mapConcurrent(removedCheckpoints, REMOVE_CONCURRENCY,
      (checkpoint) => storage.remove('checkpoints', checkpoint.id)),
  ])

  await collectBlobs(storage, groups.values(), retainedCheckpoints)
}
