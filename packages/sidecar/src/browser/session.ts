import { type BrowserCommand, type BrowserObservation, browserSite, type BrowserState, browserUrl, type ViewerInput } from '@cv/core/browser'
import { randomUUID } from 'node:crypto'
import { agentAction, approvedOrigin, installBrowser, launchPage, type LivePage, navigate, type PagePolicy, viewerAction } from './page'
import { BrowserStream, type Viewer } from './stream'

type AgentCall = {
  input: BrowserCommand
  owner: string
  userId: string
  agentId: string
  sites: string[]
  once: boolean
}
type Saved = Pick<AgentCall, 'owner' | 'userId' | 'agentId'> & {
  value: BrowserObservation
}

export class BrowserSession {
  private policy: PagePolicy = { human: false }
  private live?: LivePage
  private viewers = new Set<Viewer>()
  private agents = new Map<AbortController, string>()
  private answers = new Map<string, Saved>()
  private controller?: Viewer | 'paused'
  private revision = 0
  private queue = Promise.resolve()
  private crashed = false
  private setup = false
  private installing = false
  private pending = 0
  private closed = false
  private stream = new BrowserStream(this.viewers)
  private inspectAfterHandoff = false

  get empty() {
    return !this.pending && !this.live && !this.viewers.size
  }

  private serialize<T>(task: () => Promise<T>) {
    this.pending++
    const revision = this.revision
    const next = this.queue.then(async () => {
      await this.live?.navigation.settled
      if (this.closed || revision !== this.revision) {
        throw new Error('Control changed. Inspect the page again.')
      }
      return task()
    })
    const finished = () => {
      this.pending--
    }
    this.queue = next.then(finished, finished)
    return next
  }

  private sendState(viewer: Viewer, error?: string) {
    const page = this.live?.page
    const failure = this.live?.navigation.failure
    const controller = this.controller === viewer
      ? 'you'
      : this.controller === 'paused'
      ? 'paused'
      : this.controller
      ? 'member'
      : 'agent'
    const state: BrowserState = {
      url: failure?.url ?? browserUrl(page?.url() ?? '')?.href ?? '',
      navigationError: failure?.message,
      ...page?.viewportSize() ?? { width: 1280, height: 800 },
      controller,
      setup: this.setup,
      crashed: this.crashed,
      installing: this.installing,
      error,
    }
    viewer.socket.send(JSON.stringify(state))
  }

  private notify(error?: string) {
    for (const viewer of this.viewers) this.sendState(viewer, error)
  }

  private startStream(live: LivePage) {
    void this.stream.start(live).catch(() =>
      this.notify('Could not stream this page. Reopen the browser.')
    )
  }

  attach(viewer: Viewer) {
    this.viewers.add(viewer)
    this.sendState(viewer)
    if (!this.live) return
    if (this.viewers.size === 1) this.startStream(this.live)
    else this.stream.replay(viewer)
  }

  refreshDisplay() {
    this.stream.refreshDisplay()
  }

  detach(viewer: Viewer) {
    this.viewers.delete(viewer)
    if (this.controller === viewer) this.handoff('paused')
    if (!this.viewers.size) this.stream.stop()
  }

  private handoff(controller?: Viewer | 'paused') {
    this.revision++
    this.controller = controller
    if (this.live) {
      this.live.snapshotId = ''
      this.inspectAfterHandoff = !controller
    }
    this.policy.human = !!controller && controller !== 'paused'
    if (this.policy.human) this.policy.blocked = undefined
    this.notify()
  }

  private bind(live: LivePage) {
    this.live = live
    live.page.on('framenavigated', frame => {
      if (this.live !== live) return
      if (frame !== live.page.mainFrame()) return
      const origin = browserUrl(frame.url())?.origin
      if (this.policy.once !== origin) this.policy.once = undefined
      live.snapshotId = ''
      live.errors.length = 0
      this.stream.clear()
      this.notify()
    })
    this.stream.bind(live)
    if (this.viewers.size) this.startStream(live)
  }

  private async open() {
    if (this.live) return this.live
    const policy = this.policy
    const live = await launchPage(policy, () => {
      if (this.policy === policy && this.live) {
        this.crashed = true
        this.reset()
      }
    }, () => this.notify()).catch(error => {
      this.setup = String(error).includes("Executable doesn't exist")
      this.notify(
        this.setup
          ? 'Install Chromium on the host.'
          : 'Chromium could not start. Check host dependencies and sandbox support.',
      )
      throw error
    })
    if (this.closed || this.policy !== policy) {
      await live.close()
      throw new Error('Session closed.')
    }
    this.crashed = false
    this.setup = false
    this.bind(live)
    return live
  }

  private reset() {
    this.live = undefined
    this.inspectAfterHandoff = false
    this.stream.stop()
    this.answers.clear()
    this.policy = { human: false }
    this.handoff()
  }

  async shutdown() {
    this.closed = true
    for (const controller of this.agents.keys()) controller.abort()
    const live = this.live
    for (const viewer of this.viewers) viewer.socket.close()
    this.reset()
    await live?.close()
    await this.queue
  }

  input(viewer: Viewer, input: ViewerInput) {
    return this.serialize(async () => {
      if (viewer.access !== 'control' || !this.viewers.has(viewer)) return
      if (input.action === 'take' && (!this.controller || this.controller === 'paused')) {
        this.handoff(viewer)
        if (this.crashed) {
          await this.open()
          this.notify()
        }
        return
      }
      if (this.controller !== viewer) return
      if (input.action === 'release') return this.handoff()
      if (input.action === 'close') {
        const live = this.live
        this.reset()
        return live?.close()
      }
      if (input.action === 'install') {
        if (!viewer.admin || !this.setup) return
        this.installing = true
        this.notify()
        try {
          await installBrowser()
          this.setup = false
        } catch {
          this.installing = false
          this.notify('Chromium installation failed. Check host connectivity.')
          return
        }
        this.installing = false
        this.notify()
        if (this.controller !== viewer) return
      }
      const live = await this.open()
      if (this.controller !== viewer) return
      const target = input.action === 'navigate'
        ? input.url
        : input.action === 'reload' && live.navigation.failure?.url
      if (input.action === 'resize') {
        const size = live.page.viewportSize()
        if (size?.width === input.width && size.height === input.height) return
        this.stream.clear()
      }
      if (target) await navigate(live, this.policy, target, viewer.admin)
      else await viewerAction(live.page, input)
      this.notify()
    }).catch(() => {
      if (this.live?.navigation.failure) return
      this.sendState(viewer, this.setup
        ? 'Install Chromium on the host.'
        : 'Browser action failed. Check the URL, access and connection.')
    })
  }

  private async perform(
    { input, sites, once }: AgentCall,
    signal: AbortSignal,
  ): Promise<BrowserObservation> {
    signal.throwIfAborted()
    const reading = ['inspect', 'errors', 'screenshot'].includes(input.action)
    if (this.controller && !reading) {
      return { text: 'Human control or paused. Wait for explicit release.' }
    }
    if (!this.live && input.action !== 'navigate') {
      return { text: 'Open a site using navigate first.' }
    }
    if (this.inspectAfterHandoff && !reading && input.action !== 'navigate') {
      return { text: 'Control returned. Inspect the updated page before acting.' }
    }
    const live = await this.open()
    signal.throwIfAborted()
    this.policy.sites = sites
    if (input.action === 'navigate') {
      const origin = browserUrl(input.url ?? '')?.origin
      if (!origin || (!once && !sites.includes(browserSite(origin)))) {
        return { text: 'Site approval required.' }
      }
      this.policy.once = once ? origin : undefined
      await navigate(live, this.policy, input.url!, true, signal)
    }
    const failure = live.navigation.failure
    const current = browserUrl(failure?.url ?? live.page.url())?.origin
    if (!current || !approvedOrigin(this.policy, current)) {
      return {
        text: current
          ? 'Use navigate to request access to ' + current
          : 'Open an approved site first.',
      }
    }
    if (failure) return { text: failure.message }
    const result = await agentAction(live, input, signal)
    if (!this.controller && ['inspect', 'navigate'].includes(input.action)) {
      this.inspectAfterHandoff = false
    }
    return result
  }

  revoke(userId: string) {
    for (const [id, saved] of this.answers) {
      if (saved.userId === userId) this.answers.delete(id)
    }
    for (const [controller, user] of this.agents) if (user === userId) controller.abort()
  }

  agent(call: AgentCall, request: AbortSignal) {
    const controller = new AbortController()
    const signal = AbortSignal.any([controller.signal, request])
    this.agents.set(controller, call.userId)
    return this.serialize(async () => {
      const previous = this.live?.navigation.failure
      const value = await this.perform(call, signal).catch(() => ({
        text: this.setup
          ? 'Install Chromium from the Browser panel.'
          : 'Browser action failed. Check the page and selector before continuing.',
      }))
      const failure = this.live?.navigation.failure
      if (failure && failure !== previous) value.text = failure.message
      if (this.policy.blocked) {
        value.text = 'Navigation blocked. Request approval with navigate for '
          + this.policy.blocked
        this.policy.blocked = undefined
      }
      const id = randomUUID()
      if (signal.aborted || this.closed) return { id }
      this.answers.set(id, {
        owner: call.owner,
        userId: call.userId,
        agentId: call.agentId,
        value,
      })
      if (this.answers.size > 16) this.answers.delete(this.answers.keys().next().value!)
      return { id }
    }).finally(() => this.agents.delete(controller))
  }

  read({ key, owner, agentId }: { key: string; owner: string; agentId: string }) {
    const saved = this.answers.get(key)
    return saved?.owner === owner && saved.agentId === agentId ? saved.value : null
  }
}
