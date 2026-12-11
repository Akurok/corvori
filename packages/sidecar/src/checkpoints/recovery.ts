import { recoverJournal } from './restore'
import type { CheckpointStorage } from './storage'
import type { CaptureGroup, Checkpoint, RestoreJournal } from './types'

/** Reconciles persisted transitions before new filesystem writers can start. */
export async function recoverCaptures(storage: CheckpointStorage) {
  for (const journal of await storage.records<RestoreJournal>('journals')) {
    try {
      await recoverJournal(storage, journal)
    } catch {
      /* Retained journals fence their roots. */
    }
  }

  const groups = new Map<string, CaptureGroup>()
  for (const group of await storage.records<CaptureGroup>('groups')) {
    if (group.version !== 1) {
      throw new Error('Unsupported checkpoint group version')
    }
    if (group.released) continue
    await recoverSealedBaseline(storage, group)
    group.interrupted = true
    group.issues.push(
      'Server restarted during capture; changes may be incomplete.',
    )
    groups.set(group.id, group)
    await storage.save('groups', group.id, group)
  }

  return { groups }
}

export async function recoverSealedBaseline(
  storage: CheckpointStorage,
  group: CaptureGroup,
) {
  if (!group.pendingCheckpoint) return
  const checkpoint = await storage.read<Checkpoint>(
    'checkpoints',
    group.pendingCheckpoint,
  )
  if (checkpoint) {
    for (const file of checkpoint.files) {
      if (file.after) group.baseline[file.target] = file.after
      else delete group.baseline[file.target]
    }
  }
  group.pendingCheckpoint = undefined
}
