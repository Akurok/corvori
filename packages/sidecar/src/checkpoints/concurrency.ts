import { lstat } from 'node:fs/promises'
import path from 'node:path'

import { isMissing } from '../agent-files/storage'

/** Runs async work across items with a fixed concurrency cap, preserving order. */
export async function mapConcurrent<T, R>(
  items: readonly T[],
  limit: number,
  worker: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  if (!items.length) return []
  const results = new Array<R>(items.length)
  let next = 0
  const count = Math.min(limit, items.length)
  await Promise.all(
    Array.from({ length: count }, async () => {
      while (next < items.length) {
        const index = next++
        results[index] = await worker(items[index]!, index)
      }
    }),
  )
  return results
}

/** Verifies ancestor segments are not symlinks at most once per unique prefix. */
export class PlainPathCache {
  private verified = new Set<string>()
  private pending = new Map<string, Promise<void>>()

  async assert(target: string): Promise<void> {
    const resolved = path.resolve(target)
    if (this.verified.has(resolved)) return

    const root = path.parse(resolved).root
    const parts = resolved.slice(root.length).split(path.sep)
    let current = root

    for (const part of parts) {
      if (!part) continue
      current = path.join(current, part)
      if (this.verified.has(current)) continue
      await this.checkSegment(current)
    }
    this.verified.add(resolved)
  }

  private checkSegment(segment: string): Promise<void> {
    let check = this.pending.get(segment)
    if (!check) {
      check = this.verifySegment(segment).finally(() => {
        this.pending.delete(segment)
      })
      this.pending.set(segment, check)
    }
    return check
  }

  private async verifySegment(segment: string): Promise<void> {
    try {
      if ((await lstat(segment)).isSymbolicLink()) {
        throw new Error(`Symlink is not supported: ${segment}`)
      }
    } catch (error) {
      if (!isMissing(error)) throw error
    }
    this.verified.add(segment)
  }
}
