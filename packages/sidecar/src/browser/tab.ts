import { type BrowserColorScheme, type BrowserCommand, type BrowserObservation, browserSite, type BrowserTabInfo, browserUrl, localTarget, type ViewerInput } from '@cv/core/browser'
import type { AccessPolicy, EngineEvent, Run } from '@cv/core/browser-engine'
import { randomUUID } from 'node:crypto'
import { profileKey, type Profiles } from './profiles'
import { BrowserStream, type Viewer } from './stream'

export class Tab {
  private run?: Run
  private generation = 0
  private group?: string
  private tail = Promise.resolve()
  private closed = false
  private viewers = new Set<Viewer>()
  private feeds = new Set<Viewer>()
  readonly stream = new BrowserStream(this.feeds)
  private approvedActor?: string
  private policy: AccessPolicy = { sites: [] }
  private request?: { id: string; url: URL; expires: number }
  private document?: URL
  private documentId = 0
  private expiry?: ReturnType<typeof setTimeout>
  revision = 0
  size = { width: 1280, height: 800 }
  failure?: string
  crashed = false
  setup = false

  constructor(
    readonly info: BrowserTabInfo,
    private profiles: Profiles,
    private notify: (save?: boolean) => void,
    private colorScheme?: BrowserColorScheme,
  ) {}

  get pending() {
    if (!this.request || this.request.expires < Date.now()) return
    return { id: this.request.id, origin: this.request.url.origin }
  }

  get loaded() {
    return !!this.run
  }

  enqueue<T>(job: () => Promise<T>) {
    const revision = this.revision
    const next = this.tail.then(() => {
      if (this.closed || revision !== this.revision) throw new Error('Tab changed')
      return job()
    })
    this.tail = next.then(() => {}, () => {})
    return next
  }

  private grant(viewer: Viewer, visible: boolean) {
    if (!viewer.native) return
    void this.run?.({ kind: 'grant', token: viewer.native, visible })
      .catch(() => {})
  }

  attach(viewer: Viewer) {
    this.viewers.add(viewer)
    this.grant(viewer, true)
    if (!viewer.native) this.feed(viewer, true)
  }

  /** A native controller subscribes only while workspace UI covers the page. */
  feed(viewer: Viewer, enabled: boolean) {
    if (!enabled) {
      if (this.feeds.delete(viewer) && !this.feeds.size) this.stream.stop()
      return
    }
    if (!this.viewers.has(viewer) || this.feeds.has(viewer)) return
    this.feeds.add(viewer)
    if (this.run) this.stream.start(this.run)
    this.stream.replay(viewer)
  }

  detach(viewer: Viewer) {
    if (!this.viewers.delete(viewer)) return
    this.grant(viewer, false)
    this.feed(viewer, false)
  }

  private block(raw: string) {
    const url = browserUrl(raw)
    if (!url || url.href.length > 4096) return
    const id = randomUUID()
    this.request = { id, url, expires: Date.now() + 60000 }
    clearTimeout(this.expiry)
    this.expiry = setTimeout(() => {
      if (this.request?.id !== id) return
      this.request = undefined
      this.notify()
    }, 60000)
    this.expiry.unref()
    this.notify()
  }

  private onEvent(event: EngineEvent) {
    if (event.kind === 'viewport') {
      const { width, height } = event
      if (this.size.width === width && this.size.height === height) return
      this.size = { width, height }
      this.stream.clear()
      this.notify()
      return
    }
    if (event.kind === 'frame') {
      if (!this.failure) this.stream.frame(event, this.size.width, this.size.height)
      return
    }
    if (event.kind === 'blocked') return this.block(event.url)
    if (event.kind === 'title') {
      this.info.title = event.title.slice(0, 200)
      this.notify()
      return
    }
    this.revision++
    this.stream.clear()
    this.request = undefined
    if (event.kind === 'crash') {
      this.crashed = true
      void this.drop()
    } else {
      this.info.url = event.url
      this.info.title = ''
      if (event.kind === 'document') this.documentId = event.documentId
      this.document = event.kind === 'document' ? browserUrl(event.url) : undefined
      this.failure = event.kind === 'failure' ? event.message : undefined
      if (this.policy.once !== this.document?.origin) this.policy.once = undefined
    }
    this.notify(true)
  }

  private async drop() {
    this.generation++
    this.stream.stop()
    const run = this.run
    this.run = undefined
    this.document = undefined
    this.documentId = 0
    clearTimeout(this.expiry)
    this.request = undefined
    await run?.({ kind: 'destroy' }).catch(() => {})
  }

  async close() {
    this.closed = true
    await this.drop()
    await this.tail
  }

  async resize(size: { width: number; height: number }) {
    if (this.closed || Array.from(this.viewers).some(viewer => viewer.native)) return
    if (!this.run) {
      if (this.size.width === size.width && this.size.height === size.height) return
      this.size = size
      this.notify()
      return
    }
    await this.run({ kind: 'resize', ...size })
  }

  async setColorScheme(colorScheme: BrowserColorScheme) {
    if (this.closed || this.colorScheme === colorScheme) return
    this.colorScheme = colorScheme
    await this.run?.({ kind: 'colorScheme', colorScheme })
  }

  private async ensure(url: URL) {
    if (this.run && this.group === profileKey(url)) return this.run
    await this.drop()
    if (this.closed) throw new Error('Closed')
    this.group = profileKey(url)
    const generation = this.generation
    const initial = this.size
    const initialScheme = this.colorScheme
    const emit = (event: EngineEvent) => {
      if (generation === this.generation) this.onEvent(event)
    }
    const run = await this.profiles.create(url, emit, initial, initialScheme).catch(
      error => {
        this.setup = String(error).includes("Executable doesn't exist")
        this.crashed = !this.setup
        this.notify()
        throw error
      },
    )
    if (generation !== this.generation) {
      await run({ kind: 'destroy' })
      throw new Error('Cancelled')
    }
    let applied = initial
    while (this.size.width !== applied.width || this.size.height !== applied.height) {
      applied = this.size
      await run({ kind: 'resize', ...applied })
      if (generation !== this.generation) {
        await run({ kind: 'destroy' })
        throw new Error('Cancelled')
      }
    }
    let appliedScheme = initialScheme
    while (this.colorScheme && this.colorScheme !== appliedScheme) {
      appliedScheme = this.colorScheme
      await run({ kind: 'colorScheme', colorScheme: appliedScheme })
      if (generation !== this.generation) {
        await run({ kind: 'destroy' })
        throw new Error('Cancelled')
      }
    }
    this.run = run
    this.crashed = this.setup = false
    for (const viewer of this.viewers) {
      if (viewer.native) {
        this.feed(viewer, false)
        viewer.native = randomUUID()
      }
      this.grant(viewer, true)
    }
    if (this.feeds.size) this.stream.start(run)
    return run
  }

  async navigate(raw: string, admin: boolean, check: () => void, sites?: string[]) {
    const url = browserUrl(raw)
    if (!url || localTarget(url) && !admin) throw new Error('Restricted address')
    if (sites) this.policy.sites = sites
    const revision = this.revision
    const run = await this.ensure(url)
    check()
    this.request = undefined
    await run({ kind: 'policy', policy: this.policy })
    check()
    if (this.closed || revision !== this.revision) throw new Error('Tab changed')
    await run({
      kind: 'viewer',
      documentId: this.documentId,
      input: { action: 'navigate', url: url.href },
    })
    this.notify()
  }

  async input(viewer: Viewer, input: ViewerInput, check: () => void) {
    check()
    switch (input.action) {
      case 'close':
      case 'select':
      case 'reorder':
      case 'visibility':
      case 'mirror':
      case 'resize':
      case 'colorScheme':
      case 'open':
      case 'install':
        return
      case 'allow':
      case 'dismiss': {
        if (!this.request || this.pending?.id !== input.requestId) return
        const target = this.request.url
        this.request = undefined
        this.notify()
        if (input.action === 'allow') {
          return this.navigate(target.href, viewer.admin, check, viewer.sites)
        }
        return
      }
      case 'navigate':
        return this.navigate(input.url, viewer.admin, check, viewer.sites)
      case 'reload':
        if (!this.run || this.failure) {
          return this.navigate(this.info.url, viewer.admin, check, viewer.sites)
        }
        break
    }
    await this.run?.({ kind: 'viewer', documentId: this.documentId, input })
    this.notify()
  }

  async revokeSite(site: string) {
    this.policy.sites = this.policy.sites.filter(value => value !== site)
    if (this.policy.once && browserSite(this.policy.once) === site) {
      this.policy.once = undefined
    }
    try {
      await this.run?.({ kind: 'policy', policy: this.policy })
    } catch {
      this.onEvent({ kind: 'crash' })
    }
  }

  permitted(sites: string[], actor: string) {
    const origin = this.document?.origin
    return !!origin
      && (actor === this.approvedActor && origin === this.policy.once
        || sites.includes(browserSite(origin)))
  }

  async act(
    input: BrowserCommand,
    actor: string,
    sites: string[],
    once: boolean,
    signal: AbortSignal,
  ): Promise<BrowserObservation> {
    const navigate = input.action === 'navigate' || input.action === 'open'
    const url = browserUrl((navigate ? input.url : this.info.url) ?? '')
    if (!url) return { text: 'Supply an HTTP or HTTPS address.' }

    const allowed = sites.includes(browserSite(url.origin))
    const single = navigate
      ? once
      : this.approvedActor === actor && this.policy.once === url.origin
    if (!single && !allowed) {
      return { text: 'Use navigate to request access to ' + url.origin }
    }

    signal.throwIfAborted()
    this.approvedActor = single ? actor : undefined
    this.policy = { sites, once: single ? url.origin : undefined }
    const check = () => signal.throwIfAborted()
    check()
    if (
      !this.run
      || navigate && (this.document?.href !== url.href || this.failure || this.pending)
    ) await this.navigate(url.href, true, check)

    const run = this.run!
    const revision = this.revision
    if (this.pending) {
      return {
        text: 'Navigation blocked. Request approval with navigate for '
          + this.pending.origin,
      }
    }
    if (this.failure) {
      return { text: this.failure }
    }

    await run({ kind: 'policy', policy: this.policy })
    check()
    if (this.closed || revision !== this.revision || !this.permitted(sites, actor)) {
      return { text: 'Page changed. Inspect again.' }
    }

    const result = await run({ kind: 'agent', documentId: this.documentId, actor, input })
    check()

    const blocked = this.request && this.request.expires > Date.now()
      ? this.request.url
      : undefined
    if (blocked) {
      return {
        text: 'Navigation blocked. Request approval with navigate for ' + blocked.origin,
      }
    }
    if (this.closed || revision !== this.revision || !this.permitted(sites, actor)) {
      return { text: 'Page changed. Inspect again.' }
    }

    return result ?? { text: 'Inspect the page again.' }
  }
}
