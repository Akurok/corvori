import type { RestoreChangesResult } from '@cv/core/types/changes'

import type { FileTransition } from './forward'
import { installFile, restoreFiles } from './install'
import { checkpointLocationChanged, restoreLocations } from './locations'
import { planRestore } from './restore-plan'
import { pathScopes } from './scope'
import { captureFile, sameFile } from './snapshot'
import { type CheckpointStorage } from './storage'
import type { Checkpoint, RestoreInput, RestoreJournal } from './types'

/** Validates every target before the first write and journals rollback bytes. */
export async function restore(
  storage: CheckpointStorage,
  checkpoint: Checkpoint,
  input: RestoreInput,
): Promise<{ result: RestoreChangesResult; applied: FileTransition[] }> {
  const previous = checkpoint.operation

  if (previous?.id === input.operationId) {
    if (previous.direction !== input.direction) {
      throw new Error('Operation identity changed')
    }
    return {
      result: { summary: checkpoint.publication, conflicts: [] },
      applied: [],
    }
  }
  if (checkpoint.publication.revision !== input.revision) {
    throw new Error('Changes state changed; refresh and try again')
  }
  const expectedState = input.direction === 'revert' ? 'applied' : 'reverted'
  if (checkpoint.publication.state !== expectedState) {
    throw new Error('Changes are already in the requested state')
  }
  if (await checkpointLocationChanged(checkpoint, restoreLocations(input))) {
    if (!checkpoint.stale) {
      await storage.save('checkpoints', checkpoint.id, {
        ...checkpoint,
        stale: true,
      })
    }
    return {
      result: { summary: checkpoint.publication, conflicts: [], stale: true },
      applied: [],
    }
  }

  const reverting = input.direction === 'revert'
  const { original, conflicts, issues } = await planRestore(
    storage,
    checkpoint,
    input,
  )
  if (conflicts.length) {
    return {
      result: { summary: checkpoint.publication, conflicts },
      applied: [],
    }
  }

  const journal: RestoreJournal = {
    version: 1,
    checkpointId: checkpoint.id,
    operationId: input.operationId,
    roots: original.map((file) => file.target),
    original: [...original],
    committed: false,
  }

  await storage.save('journals', checkpoint.id, journal)

  let applied: FileTransition[]
  try {
    const restored = await restoreFiles(storage, original, journal, issues)
    applied = original
      .filter((file) => restored.has(file.target))
      .map(({ target, before, after }) => ({ target, before, after }))
    for (const file of checkpoint.files) {
      file.reverted = restored.has(file.target)
        ? reverting
        : (file.reverted ?? checkpoint.publication.state === 'reverted')
    }
    if (restored.size) {
      checkpoint.publication.state = reverting ? 'reverted' : 'applied'
    }
    checkpoint.publication.issues = [
      ...new Set([...checkpoint.publication.issues, ...issues]),
    ]
    checkpoint.publication.revision++
    checkpoint.operation = { id: input.operationId, direction: input.direction }
    await storage.save('checkpoints', checkpoint.id, checkpoint)
  } catch (error) {
    await recoverJournal(storage, journal)
    throw error
  }
  journal.committed = true
  await storage.save('journals', checkpoint.id, journal)
  await storage.remove('journals', checkpoint.id)
  return {
    result: { summary: checkpoint.publication, conflicts: [] },
    applied,
  }
}

export function journalScopes(journal: RestoreJournal) {
  return pathScopes(journal.original.map((file) => file.target))
}

/** Restores an interrupted transaction without overwriting an unexpected external edit. */
export async function recoverJournal(
  storage: CheckpointStorage,
  journal: RestoreJournal,
) {
  const checkpoint = await storage.read<Checkpoint>(
    'checkpoints',
    journal.checkpointId,
  )
  if (journal.committed || checkpoint?.operation?.id === journal.operationId) {
    await storage.remove('journals', journal.checkpointId)
    return
  }
  const failures: string[] = []
  for (const file of [...journal.original].reverse()) {
    try {
      const current = await captureFile(storage, file.target)
      if (sameFile(current, file.before)) continue
      if (!sameFile(current, file.after)) {
        throw new Error(`Recovery conflict: ${file.path}`)
      }
      await installFile(storage, file.target, file.before)
    } catch (error) {
      failures.push(String(error))
    }
  }
  if (failures.length) {
    journal.blocked = failures.join('; ')
    await storage.save('journals', journal.checkpointId, journal)
    throw new Error(`Checkpoint recovery needs attention: ${journal.blocked}`)
  }
  await storage.remove('journals', journal.checkpointId)
}
