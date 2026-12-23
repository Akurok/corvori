import { syncDirectory } from '@cv/core/fs/sync-directory'
import { randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { chmod, mkdir, open, rename, rm, symlink } from 'node:fs/promises'
import path from 'node:path'

import { assertPlainPath } from '../agent-files/storage'
import { PlainPathCache } from './concurrency'
import { isFilePermissionError } from './errors'
import { captureFile, sameFile } from './snapshot'
import type { CheckpointStorage } from './storage'
import type { CheckpointFile, FileState, RestoreJournal } from './types'

export type InstallOptions = {
  plainPaths?: PlainPathCache
  deferDirSync?: boolean
}

/** Replaces an entry atomically without following a symlink at the destination. */
export async function installFile(
  storage: CheckpointStorage,
  target: string,
  state?: FileState,
  options?: InstallOptions,
) {
  const directory = path.dirname(target)
  const assertParent = () =>
    options?.plainPaths
      ? options.plainPaths.assert(directory)
      : assertPlainPath(directory)

  await assertParent()

  if (!state) {
    await rm(target, { force: true })
    if (!options?.deferDirSync) await syncDirectory(directory)
    return
  }

  const bytes = await storage.bytes(state.hash)
  await mkdir(directory, { recursive: true })
  const temporary = `${target}.checkpoint-${randomUUID()}.tmp`
  try {
    await writeTemporary(temporary, bytes, state)
    if (!options?.plainPaths) await assertPlainPath(directory)
    await rename(temporary, target)
    if (!options?.deferDirSync) await syncDirectory(directory)
  } finally {
    await rm(temporary, { force: true })
  }
}

async function writeTemporary(target: string, bytes: Buffer, state: FileState) {
  if (state.symlink) {
    await symlink(bytes.toString(), target)
    return
  }
  const file = await open(
    target,
    constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL,
    state.mode,
  )
  try {
    await file.writeFile(bytes)
    await file.sync()
  } finally {
    await file.close()
  }
  await chmod(target, state.mode)
}

/** Applies independent file writes and returns only the entries that succeeded. */
export async function restoreFiles(
  storage: CheckpointStorage,
  files: CheckpointFile[],
  journal: RestoreJournal,
  issues: string[],
) {
  const restored = new Set<string>()
  const attempted: CheckpointFile[] = []
  const dirtyDirs = new Set<string>()
  const plainPaths = new PlainPathCache()

  for (const file of files) {
    try {
      const current = await captureFile(storage, file.target, { plainPaths })
      if (!sameFile(current, file.before)) {
        journal.original = attempted
        throw new Error(`File changed during restore: ${file.path}`)
      }
    } catch (error) {
      if (!isFilePermissionError(error)) {
        journal.original = attempted
        throw error
      }
      issues.push(`${file.path}: ${String(error)}`)
      continue
    }

    attempted.push(file)
    try {
      await installFile(storage, file.target, file.after, {
        plainPaths,
        deferDirSync: true,
      })
      restored.add(file.target)
      dirtyDirs.add(path.dirname(file.target))
    } catch (error) {
      if (!isFilePermissionError(error)) {
        journal.original = attempted
        throw error
      }
      // A failed install may have completed its rename before directory sync.
      const current = await captureFile(storage, file.target, { plainPaths })
      if (!sameFile(current, file.before)) {
        journal.original = attempted
        throw error
      }
      attempted.pop()
      issues.push(`${file.path}: ${String(error)}`)
    }
  }

  for (const directory of dirtyDirs) {
    try {
      await syncDirectory(directory)
    } catch (error) {
      journal.original = attempted
      throw error
    }
  }

  journal.original = attempted
  return restored
}
