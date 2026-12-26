import { type BrowserColorScheme, browserUrl, localTarget, type PageInput } from '@cv/core/browser'
import { type Emit, type EngineCommand, NavigationPolicy, type Placement, type Run } from '@cv/core/browser-engine'
import { screen, WebContentsView } from 'electron'
import { Automation } from './automation'
import { installBrowserControls } from './controls'

type Size = { width: number; height: number }
type Grant = Extract<EngineCommand, { kind: 'grant' }>

export class Guest {
  readonly view: WebContentsView
  private page: Electron.WebContents
  private automation: Automation
  readonly policy = new NavigationPolicy()
  readonly grants = new Set<string>()
  private placement?: Placement
  private closed = false
  private casting = false
  private parent?: Electron.BrowserWindow
  private desired?: Size
  private viewportTail = Promise.resolve()

  constructor(
    session: Electron.Session,
    private size: Size,
    private emit: Emit,
    colorScheme?: BrowserColorScheme,
  ) {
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
    this.view.setBorderRadius(12)
    this.page = this.view.webContents
    this.automation = new Automation(this.page)
    this.watch()

    if (colorScheme) {
      void this.applyColorScheme(colorScheme).catch(() => { })
    }

    installBrowserControls(this.page, () => {
      const win = this.parent
      if (!win || win.isDestroyed() || !this.placement) return
      return { win, token: this.placement.token }
    })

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
    if (win !== this.parent) this.hide()
    this.desired = undefined
    this.placement = area
    this.fitPane(area)
    if (!this.parent) {
      win.contentView.addChildView(this.view)
      this.parent = win
    }
  }

  private queueViewport<T>(work: () => Promise<T>) {
    const next = this.viewportTail.then(work, work)
    this.viewportTail = next.then(() => {}, () => {})
    return next
  }

  private grant({ token, visible }: Grant) {
    if (visible) this.grants.add(token)
    else {
      this.grants.delete(token)
      if (this.placement?.token === token) this.hide()
    }
  }

  private async applyColorScheme(colorScheme: BrowserColorScheme) {
    await this.automation.send('Emulation.setEmulatedMedia', {
      features: [{ name: 'prefers-color-scheme', value: colorScheme }],
    })
    if (this.casting && this.policy.current) {
      this.automation.needsPaint = true
      await this.automation.paint()
    }
  }

  private fitPane({ x, y, width, height }: Placement) {
    this.view.setBounds({ x, y, width, height })
    if (this.size.width === width && this.size.height === height) return
    this.automation.needsPaint = true
    this.size = { width, height }
    this.emit({ kind: 'viewport', width, height })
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
    }
  }
  run: Run = async command => {
    if (this.closed) throw new Error('Closed')
    this.policy.assertCurrent(command)
    switch (command.kind) {
      case 'grant':
        return this.grant(command)
      case 'policy':
        this.policy.access = command.policy
        break
      case 'agent':
        return this.automation.act(command.actor, command.input)
      case 'viewer':
        return this.input(command.input)
      case 'destroy':
        return this.destroy()
      case 'colorScheme':
        await this.applyColorScheme(command.colorScheme)
        break
      case 'resize':
        this.desired = { width: command.width, height: command.height }
        await this.queueViewport(async () => {
          if (this.closed || this.parent || !this.desired) return
          const target = this.desired
          if (this.size.width === target.width && this.size.height === target.height) {
            return
          }
          this.fitPane({ token: '', x: 0, y: 0, ...target })
          if (this.casting && this.policy.current) await this.automation.paint()
        })
        break
      case 'still': {
        const expected = { ...this.size }
        return this.queueViewport(async () => {
          if (this.closed) return
          if (
            this.desired
            && (this.desired.width !== expected.width
              || this.desired.height !== expected.height)
          ) return
          if (
            this.size.width !== expected.width || this.size.height !== expected.height
          ) return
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
          return { text: '', image: data }
        })
      }
      case 'cast':
        this.casting = command.enabled
        if (command.enabled) {
          await this.automation.send('Page.startScreencast', {
            format: 'jpeg',
            quality: 92,
          })
          if (this.policy.current) {
            this.automation.needsPaint = true
            await this.automation.paint()
          }
        } else {
          this.automation.needsPaint = true
          await this.automation.send('Page.stopScreencast')
        }
        break
    }
  }
}
