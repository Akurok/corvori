import { readJson, writeJson } from '@cv/core/atomic-json'
import { APP_NAME } from '@cv/core/const'
import { Database } from 'bun:sqlite'
import { existsSync, mkdirSync, realpathSync, unlinkSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { verifiedFrontend } from './frontend'

type Owner = { pid: number; children: number[]; port?: number; key?: string }
function alive(pid: number) {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== 'ESRCH'
  }
}

export class ProfileBusy extends Error {
  constructor(private file: string) {
    super(
      `${APP_NAME} is already running with this data folder. Stop it before trying again.`,
    )
  }
  async address() {
    try {
      const owner = readJson<Owner>(this.file)
      if (!owner?.key || !owner.port || !alive(owner.pid)) return
      return await verifiedFrontend(owner.port, owner.key)
    } catch {
      return
    }
  }
}

/** SQLite releases the exclusive transaction on a crash. Check for orphan services too. */
export function lockProfile(data: string) {
  mkdirSync(dirname(data), { recursive: true, mode: 0o700 })
  const path = existsSync(data)
    ? realpathSync(data)
    : join(realpathSync(dirname(data)), basename(data))
  const file = path + '.owner.json'
  const db = new Database(path + '.lock')
  try {
    db.exec('PRAGMA busy_timeout=0; BEGIN EXCLUSIVE')
    const previous = readJson<Owner>(file)
    if (previous?.children.some(alive)) throw new ProfileBusy(file)
  } catch (error) {
    db.close()
    if ((error as { code: string }).code === 'SQLITE_BUSY') throw new ProfileBusy(file)
    throw error
  }
  const owner: Owner = { pid: process.pid, children: [] }
  const save = () => writeJson(file, owner)
  try {
    save()
  } catch (error) {
    db.close()
    throw error
  }
  return {
    track(pid: number, exit: Promise<unknown>) {
      owner.children.push(pid)
      save()
      const done = () => {
        owner.children = owner.children.filter(id => id !== pid)
        save()
      }
      void exit.then(done, done)
    },
    ready(port: number, key: string) {
      Object.assign(owner, { port, key })
      save()
    },
    release() {
      if (owner.children.some(alive)) throw new Error('Services are still stopping.')
      unlinkSync(file)
      db.close()
    },
  }
}

export type ProfileLock = ReturnType<typeof lockProfile>
