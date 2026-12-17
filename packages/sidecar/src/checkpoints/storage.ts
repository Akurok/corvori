import { syncDirectory } from '@cv/core/fs/sync-directory'
import { createHash, randomUUID } from 'node:crypto'
import type { Stats } from 'node:fs'
import { lstat, mkdir, open, readdir, readFile, rename, rm } from 'node:fs/promises'
import path from 'node:path'

import { assertPlainPath, dataRoot, isMissing } from '../agent-files/storage'
import { mapConcurrent } from './concurrency'

const IO_CONCURRENCY = 32
const MAX_STAT_CACHE = 100_000
// Guard against same-tick filesystem timestamp collisions (racy-git window).
const RACY_STAT_MS = 100

type CachedFileStat = {
  dev: number
  ino: number
  size: number
  mtimeMs: number
  ctimeMs: number
  mode: number
  hash: string
}

type AtomicOptions = {
  skipDirSync?: boolean
  skipParentCheck?: boolean
}

export const digest = (bytes: Uint8Array | string) =>
  createHash('sha256').update(bytes).digest('hex')

/** Writes checkpoint records durably before acknowledging their transition. */
export class CheckpointStorage {
  private knownBlobs = new Set<string>()
  private pendingBlobs = new Map<string, Promise<string>>()
  private statCache = new Map<string, CachedFileStat>()
  private ensuredDirs = new Set<string>()
  private pendingBlobSync = false

  constructor(readonly root = path.join(dataRoot(), 'turn-checkpoints')) {}

  private filename(kind: string, id: string) {
    return path.join(this.root, kind, digest(id))
  }

  private async assertPlainLeaf(directory: string, filename: string) {
    if (!this.ensuredDirs.has(directory)) await assertPlainPath(directory)
    try {
      if ((await lstat(filename)).isSymbolicLink()) {
        throw new Error(`Symlink is not supported: ${filename}`)
      }
    } catch (error) {
      if (!isMissing(error)) throw error
    }
  }

  private async ensureDirectory(directory: string) {
    if (this.ensuredDirs.has(directory)) return
    await assertPlainPath(directory)
    await mkdir(directory, { recursive: true, mode: 0o700 })
    this.ensuredDirs.add(directory)
  }

  hasKnownBlob(hash: string) {
    return this.knownBlobs.has(hash)
  }

  /** Returns a cached content hash when regular-file stat metadata is unchanged. */
  lookupCachedHash(target: string, info: Stats): string | undefined {
    const cached = this.statCache.get(target)
    if (!cached || !this.knownBlobs.has(cached.hash)) return undefined
    const matches = cached.dev === info.dev
      && cached.ino === info.ino
      && cached.size === info.size
      && cached.mtimeMs === info.mtimeMs
      && cached.ctimeMs === info.ctimeMs
      && cached.mode === (info.mode & 0o777)
    return matches ? cached.hash : undefined
  }

  /** Records stat metadata only when timestamps predate the racy-tick window. */
  rememberFileStat(
    target: string,
    info: Stats,
    hash: string,
    observedAt: number,
  ) {
    const safeCutoff = observedAt - RACY_STAT_MS
    if (info.mtimeMs >= safeCutoff || info.ctimeMs >= safeCutoff) {
      this.statCache.delete(target)
      return
    }
    if (this.statCache.size >= MAX_STAT_CACHE && !this.statCache.has(target)) {
      this.statCache.clear()
    }
    this.statCache.set(target, {
      dev: info.dev,
      ino: info.ino,
      size: info.size,
      mtimeMs: info.mtimeMs,
      ctimeMs: info.ctimeMs,
      mode: info.mode & 0o777,
      hash,
    })
  }

  async read<T>(kind: string, id: string): Promise<T | undefined> {
    const filename = this.filename(kind, id)
    await this.assertPlainLeaf(path.dirname(filename), filename)
    try {
      return JSON.parse(await readFile(filename, 'utf8')) as T
    } catch (error) {
      if (isMissing(error)) return undefined
      throw new Error(`Cannot read checkpoint ${kind}: ${String(error)}`, {
        cause: error,
      })
    }
  }

  async records<T>(kind: string): Promise<T[]> {
    const directory = path.join(this.root, kind)
    await assertPlainPath(directory)
    let names: string[]
    try {
      names = await readdir(directory)
    } catch (error) {
      if (isMissing(error)) return []
      throw error
    }
    const valid = names.filter((name) => /^[a-f0-9]{64}$/.test(name))
    const loaded = await mapConcurrent(valid, IO_CONCURRENCY, async (name) => {
      const filename = path.join(directory, name)
      try {
        if ((await lstat(filename)).isSymbolicLink()) {
          throw new Error(`Symlink is not supported: ${filename}`)
        }
        return JSON.parse(await readFile(filename, 'utf8')) as T
      } catch (error) {
        // A disjoint restore can retire its journal after enumeration.
        if (isMissing(error)) return undefined
        throw error
      }
    })
    return loaded.filter((record): record is T => record !== undefined)
  }

  async save(kind: string, id: string, value: unknown) {
    await this.atomic(
      this.filename(kind, id),
      Buffer.from(JSON.stringify(value)),
    )
  }

  async remove(kind: string, id: string) {
    const filename = this.filename(kind, id)
    await this.assertPlainLeaf(path.dirname(filename), filename)
    await rm(filename, { force: true })
  }

  async blob(bytes: Buffer, options?: { deferDirSync?: boolean }) {
    const hash = digest(bytes)
    if (this.knownBlobs.has(hash)) return hash

    const inflight = this.pendingBlobs.get(hash)
    if (inflight) return inflight

    const write = this.writeBlob(hash, bytes, options).finally(() => {
      this.pendingBlobs.delete(hash)
    })
    this.pendingBlobs.set(hash, write)
    return write
  }

  private async writeBlob(
    hash: string,
    bytes: Buffer,
    options?: { deferDirSync?: boolean },
  ) {
    const filename = this.filename('blobs', hash)
    const directory = path.dirname(filename)
    try {
      const info = await lstat(filename)
      if (info.isSymbolicLink()) {
        throw new Error(`Symlink is not supported: ${filename}`)
      }
      if (!info.isFile()) {
        throw new Error(`Checkpoint blob is not a regular file: ${filename}`)
      }
      if (!this.ensuredDirs.has(directory)) await assertPlainPath(directory)
      this.knownBlobs.add(hash)
      return hash
    } catch (error) {
      if (!isMissing(error)) throw error
      await this.ensureDirectory(directory)
      await this.atomic(filename, bytes, {
        skipParentCheck: true,
        skipDirSync: options?.deferDirSync,
      })
      if (options?.deferDirSync) this.pendingBlobSync = true
      this.knownBlobs.add(hash)
      return hash
    }
  }

  /** Flushes a single directory sync after a batch of deferred blob writes. */
  async syncPendingBlobs() {
    if (!this.pendingBlobSync) return
    this.pendingBlobSync = false
    await syncDirectory(path.join(this.root, 'blobs'))
  }

  async bytes(hash: string) {
    const filename = this.filename('blobs', hash)
    await this.assertPlainLeaf(path.dirname(filename), filename)
    const bytes = await readFile(filename)
    if (digest(bytes) !== hash) throw new Error('Checkpoint blob is corrupt')
    return bytes
  }

  async collectBlobs(referenced: Set<string>) {
    const directory = path.join(this.root, 'blobs')
    await assertPlainPath(directory)
    for (const hash of this.knownBlobs) {
      if (!referenced.has(hash)) this.knownBlobs.delete(hash)
    }
    const retained = new Set([...referenced].map(digest))
    let names: string[]
    try {
      names = await readdir(directory)
    } catch (error) {
      if (isMissing(error)) return
      throw error
    }
    const stale = names.filter(
      (name) => /^[a-f0-9]{64}$/.test(name) && !retained.has(name),
    )
    await mapConcurrent(stale, IO_CONCURRENCY, (name) => rm(path.join(directory, name)))
  }

  private async atomic(
    filename: string,
    bytes: Buffer,
    options: AtomicOptions = {},
  ) {
    const directory = path.dirname(filename)
    if (!options.skipParentCheck) {
      await this.ensureDirectory(directory)
      await this.assertPlainLeaf(directory, filename)
    }
    const temporary = `${filename}.${randomUUID()}.tmp`
    const file = await open(temporary, 'wx', 0o600)
    try {
      await file.writeFile(bytes)
      await file.sync()
    } finally {
      await file.close()
    }
    await rename(temporary, filename)
    if (!options.skipDirSync) await syncDirectory(directory)
  }
}
