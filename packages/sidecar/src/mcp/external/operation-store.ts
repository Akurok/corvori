import { syncDirectory } from '@cv/core/fs/sync-directory'
import type { McpRuntimeScope } from '@cv/core/types'
import type { McpOperationStatus } from '@cv/core/types/mcp-operation'
import type { McpResult } from '@cv/core/types/mcp-result'
import { createHash, randomUUID } from 'node:crypto'
import { lstat, mkdir, open, readdir, readFile, rename, rm, stat } from 'node:fs/promises'
import path from 'node:path'

import { assertPlainPath } from '../../agent-files/storage'
import { mapConcurrent } from '../../checkpoints/concurrency'

const STORE_CONCURRENCY = 24

export type OperationRecord = McpOperationStatus & {
  scope: McpRuntimeScope
  fingerprint: string
  updatedAt: number
}

/** Journals dispatch before execution and retains full results until acknowledgement. */
export class McpOperationStore {
  constructor(private readonly root: string) {}

  private filename(id: string, suffix: string) {
    const key = createHash('sha256').update(id).digest('hex')
    return path.join(this.root, `${key}.${suffix}`)
  }

  async initialize() {
    await assertPlainPath(this.root)
    await mkdir(this.root, { recursive: true, mode: 0o700 })
  }

  async records() {
    await assertPlainPath(this.root)
    const names = await readdir(this.root)
    const tmpNames: string[] = []
    const jsonNames: string[] = []
    for (const name of names) {
      if (name.endsWith('.tmp')) tmpNames.push(name)
      else if (name.endsWith('.json')) jsonNames.push(name)
    }

    await mapConcurrent(tmpNames, STORE_CONCURRENCY,
      (name) => rm(path.join(this.root, name), { force: true }))
    return mapConcurrent(jsonNames, STORE_CONCURRENCY, async (name) => {
      const filename = path.join(this.root, name)
      const info = await lstat(filename)
      if (info.isSymbolicLink()) {
        throw new Error(`Symlink is not supported: ${filename}`)
      }
      return JSON.parse(await readFile(filename, 'utf8')) as OperationRecord
    })
  }

  async save(record: OperationRecord) {
    await this.atomic(this.filename(record.id, 'json'), JSON.stringify(record))
  }

  async result(id: string) {
    const filename = this.filename(id, 'result')
    await assertPlainPath(filename)
    return readFile(filename)
  }

  async saveResult(
    id: string,
    payload: McpResult | string,
    byteLength?: number,
  ) {
    const data = typeof payload === 'string' ? payload : JSON.stringify(payload)
    await this.atomic(this.filename(id, 'result'), data)
    return byteLength ?? Buffer.byteLength(data)
  }

  async resultSize(id: string) {
    try {
      return (await stat(this.filename(id, 'result'))).size
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return 0
      throw error
    }
  }

  async acknowledge(id: string) {
    await rm(this.filename(id, 'result'), { force: true })
  }

  async forget(id: string) {
    await this.acknowledge(id)
    await rm(this.filename(id, 'json'), { force: true })
  }

  private async atomic(filename: string, data: string) {
    await assertPlainPath(filename)
    const temporary = `${filename}.${randomUUID()}.tmp`
    const file = await open(temporary, 'wx', 0o600)
    try {
      await file.writeFile(data)
      await file.sync()
    } finally {
      await file.close()
    }
    await rename(temporary, filename)
    await syncDirectory(this.root)
  }
}
