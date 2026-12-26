import { type BrowserColorScheme, browserSite, localTarget } from '@cv/core/browser'
import type { Emit, Run } from '@cv/core/browser-engine'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import type { BrowserContext, Page } from 'playwright'
import { desktopEnabled, desktopRunner } from './native'
import { Navigation } from './navigation'
import { browserProxy } from './network'
import { playwrightPage } from './page'

/** Public sites share a profile. Separate loopback services cannot share a proxy. */
export function profileKey(url: URL) {
  if (!localTarget(url)) return 'web'
  return browserSite(url.origin).replace(/[^a-z0-9]/gi, '-')
}

async function launch(profile: string, port: number, pages: WeakSet<Page>) {
  const { chromium } = await import('playwright')

  const names = [
    'HOME',
    'PATH',
    'TMPDIR',
    'TEMP',
    'TMP',
    'SystemRoot',
    'LOCALAPPDATA',
    'USERPROFILE',
    'LANG',
  ]
  const env = Object.fromEntries(
    names.flatMap(name => process.env[name] ? [[name, process.env[name]!]] : []),
  )
  const context = await chromium.launchPersistentContext(profile, {
    chromiumSandbox: true,
    env,
    acceptDownloads: false,
    serviceWorkers: 'block',
    proxy: { server: 'http://127.0.0.1:' + port, bypass: '<-loopback>' },
    args: ['--disable-quic', '--force-webrtc-ip-handling-policy=disable_non_proxied_udp'],
  })

  context.setDefaultTimeout(5000)
  context.setDefaultNavigationTimeout(15000)

  // Only pages created by the tab manager may issue network requests.
  await context.route('**/*', route => {
    try {
      const page = route.request().frame().page()
      if (pages.has(page)) return route.continue()
    } catch {
      // Popups can issue their first request before a frame exists.
    }
    return route.abort()
  })
  context.on('page', page => {
    setImmediate(() => {
      if (!pages.has(page)) void page.close().catch(() => {})
    })
  })

  return context
}

async function createGroup(root: string, url: URL) {
  const pages = new WeakSet<Page>()
  const records = new Set<Navigation>()
  const local = localTarget(url) ? url : undefined
  const proxy = await browserProxy(() => local, (address, error) => {
    for (const record of records) record.record(address, error)
  })
  const profile = join(root, desktopEnabled ? 'electron' : 'playwright', profileKey(url))
  let context: BrowserContext | undefined

  async function create(
    emit: Emit,
    size: { width: number; height: number },
    colorScheme?: BrowserColorScheme,
  ) {
    if (desktopEnabled) {
      const run = desktopRunner(randomUUID(), emit)
      try {
        await run({ kind: 'create', profile, port: proxy.port, size, colorScheme })
      } catch (error) {
        await run({ kind: 'destroy' }).catch(() => {})
        throw error
      }
      return run
    }
    const navigation = new Navigation(() => {
      if (navigation.failure) emit({ kind: 'failure', ...navigation.failure })
    })
    records.add(navigation)
    const page = await context!.newPage()
    pages.add(page)
    const driver = await playwrightPage(page, navigation, emit, size, colorScheme)
    const run: Run = command => {
      if (command.kind === 'destroy') records.delete(navigation)
      return driver(command)
    }
    return run
  }

  async function close() {
    await context?.close().catch(() => {})
    proxy.close()
  }

  try {
    if (!desktopEnabled) context = await launch(profile, proxy.port, pages)
    return { create, close }
  } catch (error) {
    proxy.close()
    throw error
  }
}

type Group = {
  ready: ReturnType<typeof createGroup>
  users: number
  closing?: Promise<void>
}

export class Profiles {
  private groups = new Map<string, Group>()

  constructor(readonly root: string) {}

  private release(key: string, group: Group) {
    if (--group.users > 0) return
    group.closing = group.ready
      .then(value => value.close())
      .catch(() => {})
      .finally(() => {
        if (this.groups.get(key) === group) this.groups.delete(key)
      })
    return group.closing
  }

  async create(
    url: URL,
    emit: Emit,
    size: { width: number; height: number },
    colorScheme?: BrowserColorScheme,
  ): Promise<Run> {
    const key = profileKey(url)
    let group = this.groups.get(key)

    if (group?.closing) {
      await group.closing
      return this.create(url, emit, size, colorScheme)
    }
    if (!group) {
      group = { ready: createGroup(this.root, url), users: 0 }
      this.groups.set(key, group)
    }

    group.users++

    try {
      const run = await (await group.ready).create(emit, size, colorScheme)
      let closed = false
      return async command => {
        if (closed) throw new Error('Closed')
        if (command.kind !== 'destroy') return run(command)
        closed = true
        try {
          await run(command)
        } finally {
          await this.release(key, group)
        }
      }
    } catch (error) {
      await this.release(key, group)
      throw error
    }
  }

  async close() {
    await Promise.allSettled(
      [...this.groups.values()].map(async group =>
        group.closing ?? (await group.ready).close()
      ),
    )
    this.groups.clear()
  }
}
