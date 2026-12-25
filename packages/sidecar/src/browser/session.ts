import { type BrowserCommand, type BrowserObservation, browserSite, type BrowserState, browserUrl, localTarget, type ViewerInput } from '@cv/core/browser'
import { randomUUID } from 'node:crypto'
import { installBrowser } from './page'
import { Profiles } from './profiles'
import { TabStore } from './storage'
import type { Viewer } from './stream'
import { Tab } from './tab'

type AgentCall = {
  input: BrowserCommand
  toolCallId?: string
  owner: string
  userId: string
  agentId: string
  sites: string[]
  once: boolean
}
type Saved = Pick<AgentCall, 'owner' | 'userId' | 'agentId'> & {
  value: BrowserObservation
}

type CallTarget = Omit<AgentCall, 'sites' | 'once'>

function approvalKey({ owner, userId, agentId, toolCallId }: CallTarget) {
  return JSON.stringify([owner, userId, agentId, toolCallId])
}

export class BrowserSession {
  private approvals = new Map<
    string,
    { id?: string; revision?: number; url?: string; expires: number }
  >()
  private store: TabStore
  private profiles: Profiles
  private tabs = new Map<string, Tab>()
  private viewers = new Set<Viewer>()
  private agents = new Map<AbortController, string>()
  private selection = new Map<string, string>()
  private answers = new Map<string, Saved>()
  private closed = false
  private installing = false

  constructor(sessionId: string) {
    this.store = new TabStore(sessionId)
    this.profiles = new Profiles(this.store.root)
    for (const entry of this.store.load()) this.add(entry.url, entry.id)
  }
  private add(url: string, id: string = randomUUID()) {
    if (this.closed) throw new Error('Browser stopped')
    this.store.check()
    const tab = new Tab({ id, url, title: '' }, this.profiles, this.notify)
    this.tabs.set(id, tab)
    return tab
  }
  private current(viewer: Viewer) {
    return this.tabs.get(viewer.selected ?? '')
  }

  private state(viewer: Viewer, error?: string) {
    const tab = this.current(viewer)
    const state: BrowserState = {
      tabs: Array.from(this.tabs.values(), t => t.info),
      selected: tab?.info.id,
      url: tab?.info.url ?? '',
      revision: tab?.revision ?? 0,
      ...tab?.size ?? { width: 1280, height: 800 },
      native: tab?.loaded ? viewer.native : undefined,
      sleeping: !tab?.loaded,
      pending: tab?.pending,
      crashed: tab?.crashed,
      setup: tab?.setup,
      installing: this.installing,
      navigationError: tab?.failure,
      error,
    }
    viewer.socket.send(JSON.stringify(state))
  }

  private notify = (save = false) => {
    if (this.closed) return
    let error: string | undefined
    if (save) {
      try {
        this.store.save(Array.from(this.tabs.values(), tab => tab.info))
      } catch {
        error = 'Could not save browser tabs.'
      }
    }
    for (const viewer of this.viewers) this.state(viewer, error)
  }
  attach(viewer: Viewer) {
    this.viewers.add(viewer)
    this.state(viewer)
  }
  refreshDisplay(viewer: Viewer) {
    this.current(viewer)?.stream.refreshDisplay()
  }
  detach(viewer: Viewer) {
    this.viewers.delete(viewer)
    this.current(viewer)?.detach(viewer)
  }
  private select(viewer: Viewer, tab?: Tab) {
    this.current(viewer)?.detach(viewer)
    if (viewer.native) viewer.native = randomUUID()
    viewer.selected = tab?.info.id
    this.state(viewer)
    if (!viewer.hidden) tab?.attach(viewer)
  }
  private async remove(tab: Tab) {
    this.tabs.delete(tab.info.id)
    for (const [actor, id] of this.selection) {
      if (id === tab.info.id) this.selection.delete(actor)
    }
    for (const viewer of this.viewers) {
      if (viewer.selected === tab.info.id) {
        tab.detach(viewer)
        viewer.selected = undefined
      }
    }
    this.notify(true)
    await tab.close()
  }

  private async install() {
    this.installing = true
    this.notify()
    try {
      await installBrowser()
    } finally {
      this.installing = false
      this.notify()
    }
  }

  async input(viewer: Viewer, input: ViewerInput, tabId?: string, revision?: number) {
    if (this.closed || !this.viewers.has(viewer)) return
    const control = viewer.access === 'control'
    const check = () => {
      if (!this.viewers.has(viewer) || this.closed || !control) {
        throw new Error('Access expired')
      }
    }
    try {
      if (input.action === 'visibility') {
        if (!!viewer.hidden === !input.visible) return
        viewer.hidden = !input.visible
        const current = this.current(viewer)
        if (viewer.hidden) current?.detach(viewer)
        else current?.attach(viewer)
        this.state(viewer)
        return
      }
      if (input.action === 'select') {
        const target = this.tabs.get(input.tabId ?? '')
        this.select(viewer, target)
        if (target && !target.loaded && !target.crashed && control) {
          await target.enqueue(() =>
            target.navigate(target.info.url, viewer.admin, check, viewer.sites)
          )
        }
        return
      }
      if (!control) return
      if (input.action === 'mirror') {
        if (input.token === viewer.native) {
          this.current(viewer)?.feed(viewer, input.enabled)
        }
        return
      }
      if (input.action === 'open') {
        if (!viewer.admin && localTarget(new URL(input.url))) {
          throw new Error('Restricted address')
        }
        const tab = this.add(input.url)
        this.select(viewer, tab)
        this.notify(true)
        await tab.enqueue(() =>
          tab.navigate(input.url, viewer.admin, check, viewer.sites)
        )
        return
      }
      if (input.action === 'install') {
        if (viewer.admin) await this.install()
        return
      }
      if (input.action === 'close') {
        const tab = this.tabs.get(input.tabId)
        if (tab) await this.remove(tab)
        return
      }
      const tab = this.current(viewer)
      if (viewer.hidden || !tab || tabId !== tab.info.id || revision !== tab.revision) {
        return
      }
      await tab.enqueue(() => tab.input(viewer, input, () => {
        check()
        if (this.current(viewer) !== tab) throw new Error('Selection changed')
      }))
    } catch {
      if (this.viewers.has(viewer)) {
        this.state(viewer,
          'Could not open or update this page. Check access and the address.')
      }
    }
  }
  private describe(actor: string, sites: string[]) {
    const tabs = Array.from(this.tabs.values(), tab => ({
      id: tab.info.id,
      selected: this.selection.get(actor) === tab.info.id,
      ...tab.permitted(sites, actor)
        ? tab.info
        : { origin: browserUrl(tab.info.url)?.origin },
    }))
    return { text: JSON.stringify(tabs) }
  }

  /** Pin an approval to the document selected before the human was asked. */
  prepare(call: CallTarget) {
    const key = approvalKey(call)
    if (this.approvals.has(key)) return
    const actor = JSON.stringify([call.userId, call.agentId])
    const id = call.input.tabId ?? this.selection.get(actor)
    if (this.approvals.size >= 128) {
      this.approvals.delete(this.approvals.keys().next().value!)
    }
    this.approvals.set(key, {
      id,
      revision: id ? this.tabs.get(id)?.revision : undefined,
      url: call.input.url,
      expires: Date.now() + 900000,
    })
  }

  private async perform(call: AgentCall, signal: AbortSignal) {
    const { input, sites, once } = call
    const actor = JSON.stringify([call.userId, call.agentId])
    if (input.action === 'list') return this.describe(actor, sites)
    const key = approvalKey(call)
    const pending = this.approvals.get(key)
    this.approvals.delete(key)
    const id = pending ? pending.id : input.tabId ?? this.selection.get(actor)
    let tab = id ? this.tabs.get(id) : undefined
    if (
      pending
      && (pending.expires < Date.now() || pending.url !== input.url
        || pending.revision !== tab?.revision)
    ) {
      return { text: 'Tab changed while awaiting approval. Inspect the tab list again.' }
    }
    if (!pending && input.action === 'navigate' && once && call.toolCallId) {
      return { text: 'Approval expired. Request navigation again.' }
    }
    if (input.action === 'navigate' || input.action === 'open') {
      const url = browserUrl(input.url ?? '')
      if (!url || !once && !sites.includes(browserSite(url.origin))) {
        return { text: 'Site approval required.' }
      }
      if (input.action === 'open' || !tab && !input.tabId) {
        tab = this.add(url.href)
        this.selection.set(actor, tab.info.id)
        this.notify(true)
      }
    }
    if (!tab) {
      return {
        text: id ? 'Tab closed. List tabs again.' : 'Open a site using navigate first.',
      }
    }
    if (input.action === 'select') {
      this.selection.set(actor, tab.info.id)
      return this.describe(actor, sites)
    }
    if (input.action === 'close') {
      if (!tab.permitted(sites, actor)) return { text: 'Site approval required.' }
      await this.remove(tab)
      return this.describe(actor, sites)
    }
    if (input.action === 'navigate') this.selection.set(actor, tab.info.id)
    const result = await tab.enqueue(() => tab.act(input, actor, sites, once, signal))
    if (input.action === 'open' && result.text.startsWith('{')) {
      result.text = JSON.stringify({ ...JSON.parse(result.text), tabId: tab.info.id })
    }
    return result
  }

  async agent(call: AgentCall, request: AbortSignal) {
    const controller = new AbortController()
    this.agents.set(controller, call.userId)
    const signal = AbortSignal.any([controller.signal, request])
    try {
      const value = await this.perform(call, signal).catch(() => ({
        text: 'Browser action failed. Check the tab and inspect again.',
      }))
      const id = randomUUID()
      if (!this.closed && !signal.aborted) {
        const { userId, agentId, owner } = call
        this.answers.set(id, { userId, agentId, owner, value })
        if (this.answers.size > 16) this.answers.delete(this.answers.keys().next().value!)
      }
      return { id }
    } finally {
      this.agents.delete(controller)
    }
  }

  revoke(userId: string) {
    for (const [id, saved] of this.answers) {
      if (saved.userId === userId) this.answers.delete(id)
    }
    for (const [controller, user] of this.agents) if (user === userId) controller.abort()
  }
  read({ key, owner, agentId }: { key: string; owner: string; agentId: string }) {
    const saved = this.answers.get(key)
    return saved?.owner === owner && saved.agentId === agentId ? saved.value : null
  }

  async revokeSite(origin: string) {
    const site = browserSite(origin)
    for (const viewer of this.viewers) {
      viewer.sites = viewer.sites?.filter(value => value !== site)
    }
    for (const controller of this.agents.keys()) controller.abort()
    this.answers.clear()
    await Promise.all([...this.tabs.values()].map(tab => tab.revokeSite(site)))
  }

  async shutdown(preserveConnections = false) {
    this.closed = true
    for (const controller of this.agents.keys()) controller.abort()
    if (!preserveConnections) { for (const viewer of this.viewers) viewer.socket.close() }
    this.answers.clear()
    this.viewers.clear()
    await Promise.all([...this.tabs.values()].map(tab => tab.close()))
    await this.profiles.close()
  }
}
