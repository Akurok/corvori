import { browserUrl, localTarget, type PageInput } from '@cv/core/browser'
import { type Emit, NavigationPolicy, type Placement, type Run } from '@cv/core/browser-engine'
import type { BrowserSnapshot } from '@cv/core/desktop'
import { screen, WebContentsView } from 'electron'
import { Automation } from './automation'

type Size = { width: number; height: number }
type AppliedLayout = {
  x: number
  y: number
  width: number
  height: number
  viewWidth: number
  viewHeight: number
  scale: number
  emulated: boolean
}

export class Guest {
  readonly view: WebContentsView
  private page: Electron.WebContents
  private automation: Automation
  readonly policy = new NavigationPolicy()
  readonly grants = new Set<string>()
  private placement?: Placement
  private applied?: AppliedLayout
  private closed = false
  private casting = false
  private parent?: Electron.BrowserWindow
  constructor(session: Electron.Session, private size: Size, private emit: Emit) {
    this.view = new WebContentsView({
      webPreferences: {
        session,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        backgroundThrottling: false,
        webSecurity: true,
        webviewTag: false,
        disableDialogs: true,
      },
    })
    this.page = this.view.webContents
    this.automation = new Automation(this.page)
    this.watch()
    this.view.setBounds({ x: 0, y: 0, ...this.size })
  }
  private watch() {
    const page = this.page
    page.setWindowOpenHandler(() => ({ action: 'deny' }))
    page.on('will-attach-webview', event => event.preventDefault())
    page.on('will-navigate', (event, url) => {
      if (!this.allow(url, true)) event.preventDefault()
    })
    page.on('did-navigate', (_, url) => this.commit(url))
    page.on('did-navigate-in-page', (_, url, main) => {
      if (main) this.commit(url)
    })
    page.on('page-title-updated', (_, title) => this.emit({ kind: 'title', title }))
    page.on('did-fail-load', (_, code, reason, url, main) => {
      if (!main || code === -3 || code === -20 || !browserUrl(url)) return
      this.emit({ kind: 'failure', url, message: reason })
    })
    page.on('console-message', event => {
      if (event.level !== 'error') return
      const errors = this.automation.errors
      if (errors.length >= 30) errors.shift()
      errors.push(event.message.slice(0, 2000))
    })
    page.on('render-process-gone', () => this.crash())
    page.on('destroyed', () => this.crash())
    page.debugger.on('detach', () => this.crash())
    page.debugger.on('message', (_, method, params) => {
      if (method !== 'Page.screencastFrame') return
      const { data, metadata, sessionId } = params
      void this.automation.send('Page.screencastFrameAck', { sessionId }).catch(() => {})
      if (!this.casting) return
      this.emit({
        kind: 'frame',
        data,
        x: metadata.scrollOffsetX,
        y: metadata.scrollOffsetY,
        ...this.size,
      })
    })
    page.debugger.attach()
  }
  private commit(url: string) {
    if (!browserUrl(url)) return
    this.policy.commit(url)
    this.layout(true)
    this.automation.reset()
    this.emit({ kind: 'document', documentId: this.policy.documentId, url })
    if (this.casting) void this.automation.paint().catch(() => {})
  }
  allow(raw: string, main: boolean) {
    if (this.closed || !this.page.debugger.isAttached()) return false
    if (!main && /^(data|blob):/.test(raw)) return true
    const url = browserUrl(raw.replace(/^ws(s?):/, 'http$1:'))
    if (!url) return false
    const source = this.policy.target ?? this.policy.current
    if (!main) return !localTarget(url) || source?.origin === url.origin
    if (this.policy.allow(raw)) return true
    this.policy.target = undefined
    this.emit({ kind: 'blocked', url: raw })
    return false
  }
  private crash() {
    if (this.closed) return
    this.emit({ kind: 'crash' })
    this.destroy()
  }
  destroy() {
    if (this.closed) return
    this.closed = true
    this.hide()
    if (!this.page.isDestroyed()) this.page.close({ waitForBeforeUnload: false })
  }
  hide() {
    if (this.parent && !this.parent.isDestroyed()) {
      this.parent.contentView.removeChildView(this.view)
    }
    this.parent = undefined
    this.placement = undefined
  }
  show(win: Electron.BrowserWindow, area: Placement) {
    if (this.closed || !this.grants.has(area.token)) return
    if (win !== this.parent) {
      this.hide()
      this.placement = area
      this.layout()
      win.contentView.addChildView(this.view)
      this.parent = win
      return
    }
    this.placement = area
    this.layout()
  }
  private async captureBytes(win: Electron.BrowserWindow) {
    const grab = async () => {
      const image = await this.page.capturePage().catch(() => undefined)
      if (!image || this.closed || this.parent !== win || image.isEmpty()) return
      return new Uint8Array(image.toPNG())
    }
    const first = await grab()
    if (first || this.closed || this.parent !== win || win.isDestroyed()) return first
    // Force a fresh compositor frame and retry when Viz has not painted the latest layout yet.
    this.automation.needsPaint = true
    await this.automation.paint().catch(() => {})
    const retry = await grab()
    if (retry || this.closed || this.parent !== win || win.isDestroyed()) return retry
    const shot = await this.automation.send('Page.captureScreenshot', {
      format: 'png',
    }).catch(() => undefined)
    if (shot?.data) return new Uint8Array(Buffer.from(shot.data, 'base64'))
    return undefined
  }
  /** Capture the displayed native view and its exact CSS bounds for overlay fallback. */
  async capture(win: Electron.BrowserWindow): Promise<BrowserSnapshot | undefined> {
    if (this.closed || this.parent !== win || win.isDestroyed()) return
    const bytes = await this.captureBytes(win)
    if (!bytes || this.closed || this.parent !== win || win.isDestroyed()) return
    const zoom = win.webContents.getZoomFactor() || 1
    const rect = this.view.getBounds()
    return {
      bytes,
      bounds: {
        x: rect.x / zoom,
        y: rect.y / zoom,
        width: rect.width / zoom,
        height: rect.height / zoom,
      },
    }
  }
  private sameLayout(next: AppliedLayout) {
    const prev = this.applied
    return !!prev
      && prev.x === next.x
      && prev.y === next.y
      && prev.width === next.width
      && prev.height === next.height
      && prev.viewWidth === next.viewWidth
      && prev.viewHeight === next.viewHeight
      && prev.scale === next.scale
      && prev.emulated === next.emulated
  }
  private layout(force = false) {
    const box = this.placement ?? { x: 0, y: 0, ...this.size }
    const scale = Math.min(box.width / this.size.width, box.height / this.size.height)
    const width = Math.round(this.size.width * scale)
    const height = Math.round(this.size.height * scale)
    const x = box.x + Math.round((box.width - width) / 2)
    const y = box.y + Math.round((box.height - height) / 2)
    const emulated = !!this.policy.current
    const next: AppliedLayout = {
      x,
      y,
      width,
      height,
      viewWidth: this.size.width,
      viewHeight: this.size.height,
      scale,
      emulated,
    }
    if (!force && this.sameLayout(next)) return
    this.applied = next
    this.view.setBounds({ x, y, width, height })
    this.automation.scale = scale
    this.automation.needsPaint = true
    if (!emulated) return
    this.page.enableDeviceEmulation(
      {
        screenPosition: 'desktop',
        viewSize: this.size,
        scale,
        deviceScaleFactor: 1,
      } as Electron.Parameters,
    )
  }
  private async input(input: PageInput) {
    const history = this.page.navigationHistory
    switch (input.action) {
      case 'navigate': {
        this.policy.target = browserUrl(input.url)
        try {
          await this.page.loadURL(input.url)
        } catch {
          if (this.policy.target) {
            this.emit({
              kind: 'failure',
              url: input.url,
              message: 'Could not load this address.',
            })
          }
        } finally {
          this.policy.target = undefined
        }
        break
      }
      case 'reload':
        return this.page.reload()
      case 'back':
        if (history.canGoBack()) history.goBack()
        break
      case 'forward':
        if (history.canGoForward()) history.goForward()
        break
      case 'type':
        await this.automation.send('Input.insertText', { text: input.text })
        break
      case 'press':
        await this.automation.key(input.text)
        break
      case 'click':
        await this.automation.click(input)
        break
      case 'scroll':
        await this.automation.scroll(input.x, input.y, input.dx, input.dy)
        break
      case 'resize':
        this.size = { width: input.width, height: input.height }
        this.layout()
    }
  }
  run: Run = async command => {
    if (this.closed) throw new Error('Closed')
    this.policy.assertCurrent(command)
    switch (command.kind) {
      case 'grant':
        if (command.visible) this.grants.add(command.token)
        else {
          this.grants.delete(command.token)
          if (this.placement?.token === command.token) this.hide()
        }
        break
      case 'policy':
        this.policy.access = command.policy
        break
      case 'agent':
        return this.automation.act(command.actor, command.input)
      case 'viewer':
        return this.input(command.input)
      case 'destroy':
        return this.destroy()
      case 'still': {
        const display = this.parent
          ? screen.getDisplayMatching(this.parent.getBounds())
          : screen.getPrimaryDisplay()
        const { data } = await this.automation.send('Page.captureScreenshot', {
          format: 'png',
          clip: {
            x: command.x,
            y: command.y,
            ...this.size,
            scale: command.scale / display.scaleFactor,
          },
        })
        // A clipped capture can reset Chromium's emulation transform.
        if (!this.closed) this.layout(true)
        return { text: '', image: data }
      }
      case 'cast':
        this.casting = command.enabled
        if (command.enabled) {
          if (!this.parent) this.layout()
          await this.automation.send('Page.startScreencast', {
            format: 'jpeg',
            quality: 92,
          })
          if (this.policy.current) await this.automation.paint()
        } else await this.automation.send('Page.stopScreencast')
        break
    }
  }
}
