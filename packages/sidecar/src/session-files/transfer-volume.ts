import { constants } from 'node:fs'
import { copyFile, lstat, mkdtemp, readFile, rename, rm, rmdir, writeFile } from 'node:fs/promises'
import path from 'node:path'

import { assertPlainPath, isMissing } from '../agent-files/storage'

type LocalStage = {
  directory: string
  dev: number
  ino: number
  target: string
}
const receipt = (stage: string) => `${stage}.volume.json`

async function localStage(stage: string) {
  const raw = await readFile(receipt(stage), 'utf8').catch((error) => {
    if (!isMissing(error)) throw error
  })
  return raw ? JSON.parse(raw) as LocalStage : undefined
}

async function verifyStage(entry: LocalStage, target: string) {
  if (path.dirname(entry.directory) !== path.dirname(target)) {
    throw new Error('Attachment staging target changed')
  }

  await assertPlainPath(entry.directory)
  const actual = await lstat(entry.directory)
  if (
    !actual.isDirectory() || actual.dev !== entry.dev
    || actual.ino !== entry.ino
  ) throw new Error('Attachment staging directory changed')

  const file = path.join(entry.directory, 'bytes')
  await assertPlainPath(file)
  return file
}

export async function stagedCopyOnVolume(stage: string, target: string) {
  let entry = await localStage(stage)
  if (!entry) {
    const directory = await mkdtemp(
      path.join(path.dirname(target), '.corvori-transfer-'),
    )
    try {
      const { dev, ino } = await lstat(directory)
      entry = { directory, dev, ino, target }
      const pending = `${receipt(stage)}.partial`
      await writeFile(pending, JSON.stringify(entry), { mode: 0o600 })
      await rename(pending, receipt(stage))
    } catch (error) {
      await rm(directory, { recursive: true, force: true })
      throw error
    }
  }
  const file = await verifyStage(entry, target)
  if (await lstat(file).catch(ignoreMissing)) return file
  const partial = `${file}.partial`
  await rm(partial, { force: true })
  await copyFile(stage, partial, constants.COPYFILE_EXCL)
  await rename(partial, file)
  return file
}

export async function findStagedCopy(stage: string, target: string) {
  const entry = await localStage(stage)
  if (!entry) return stage
  const file = await verifyStage(entry, target)
  return await lstat(file).catch(ignoreMissing) ? file : stage
}

export async function removeVolumeStage(stage: string) {
  const entry = await localStage(stage)
  if (!entry) return
  try {
    await verifyStage(entry, entry.target)
  } catch {
    // A replacement is outside the transfer's ownership.
    return
  }
  for (const name of ['bytes', 'bytes.partial']) {
    await rm(path.join(entry.directory, name), { force: true })
  }
  await rmdir(entry.directory).catch((error) => {
    if ((error as NodeJS.ErrnoException).code !== 'ENOTEMPTY') throw error
  })
}

function ignoreMissing(error: unknown) {
  if (!isMissing(error)) throw error
}
