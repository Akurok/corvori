import { type BrowserTabInfo, browserUrl } from '@cv/core/browser'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { identifier } from '../agent-files/storage'
import { sessionTombstone } from '../session-files/storage'

const saved = z.array(
  z.object({
    id: z.string().uuid(),
    url: z.string().max(4096).refine(raw => !!browserUrl(raw)),
  }),
)

export function profileRoot(sessionId: string) {
  const root = process.env.CHAT_DATA_DIR
  if (!root) throw new Error('Missing host profile directory')
  return join(root, 'browser', identifier(sessionId))
}

export class TabStore {
  readonly root: string
  constructor(readonly sessionId: string) {
    this.root = profileRoot(sessionId)
  }
  private get path() {
    return join(this.root, 'tabs.json')
  }
  check() {
    if (
      process.env.CHAT_SIDECAR_DATA_DIR && existsSync(sessionTombstone(this.sessionId))
    ) throw new Error('Deleted conversation')
  }
  load() {
    this.check()
    if (!existsSync(this.path)) return []
    return saved.parse(JSON.parse(readFileSync(this.path, 'utf8')))
  }
  save(tabs: BrowserTabInfo[]) {
    this.check()
    mkdirSync(this.root, { recursive: true, mode: 0o700 })
    const next = join(this.root, randomUUID())
    const addresses = tabs.filter(t => t.url.length <= 4096 && browserUrl(t.url)).map((
      { id, url },
    ) => ({ id, url }))
    writeFileSync(next, JSON.stringify(addresses), { mode: 0o600 })
    renameSync(next, this.path)
  }
}
export async function purgeStorage(sessionId: string) {
  await rm(profileRoot(sessionId), { recursive: true, force: true, maxRetries: 3 })
}
