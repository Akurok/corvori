import { browserUrl } from '@cv/core/browser'
import { APP_NAME } from '@cv/core/const'
import { app, BrowserWindow, dialog, screen, shell } from 'electron'
import { createHash, createHmac, randomBytes } from 'node:crypto'
import { join } from 'node:path'
import { allowedRequest } from './policy'
import { configureTitlebar, windowOptions } from './titlebar'

export type WindowVisibility = {
  visible: boolean
  minimized: boolean
  maximized?: boolean
}

export function restoreWindow(
  win: BrowserWindow,
  state: WindowVisibility,
  focus: boolean,
) {
  if (!state.visible) return
  if (state.minimized) {
    win.showInactive()
    win.minimize()
    return
  }
  if (focus) {
    if (win.isMinimized()) win.restore()
    win.show()
    win.focus()
  } else {
    win.showInactive()
  }
  if (state.maximized) win.maximize()
}

export function sameOriginUrl(currentUrl: string, origin: string) {
  try {
    return currentUrl && new URL(currentUrl).origin === origin ? currentUrl : origin
  } catch {
    return origin
  }
}

export function windowBounds(saved?: Electron.Rectangle) {
  if (saved && [saved.x, saved.y, saved.width, saved.height].every(Number.isFinite)) {
    const area = screen.getDisplayMatching(saved).workArea
    const width = Math.min(area.width, Math.max(620, saved.width))
    const height = Math.min(area.height, Math.max(470, saved.height))
    return {
      width,
      height,
      x: Math.max(area.x, Math.min(saved.x, area.x + area.width - width)),
      y: Math.max(area.y, Math.min(saved.y, area.y + area.height - height)),
    }
  }
  return { width: 1180, height: 810 }
}

export function workspace(
  origin: string,
  bounds?: Electron.Rectangle,
  key?: string,
  nativeDecorations = false,
) {
  const partition = key
    ? 'persist:local'
    : 'persist:remote-' + createHash('sha256').update(origin).digest('hex')

  const win = new BrowserWindow({
    ...windowBounds(bounds),
    ...windowOptions(nativeDecorations),
    minWidth: 620,
    minHeight: 470,
    show: false,
    title: APP_NAME,
    webPreferences: {
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      partition,
      preload: key ? join(app.getAppPath(), 'preload.cjs') : undefined,
    },
  })

  configureTitlebar(win, nativeDecorations)

  const contents = win.webContents
  const session = contents.session

  session.setPermissionCheckHandler(() => false) // dprint-ignore
  session.setPermissionRequestHandler((_contents, _permission, callback) => callback(false))

  session.webRequest.onBeforeRequest((details, callback) => {
    // Electron loads its bundled inspector in a separate WebContents.
    const bundledDevTools = details.webContents?.getType() === 'remote'
      && details.url.startsWith('devtools://devtools/bundled/')
    if (bundledDevTools) return callback({ cancel: false })

    const main = details.resourceType === 'mainFrame'
    callback({
      cancel: key
        ? main && new URL(details.url).origin !== origin
        : !allowedRequest(origin, details.url, main),
    })
  })

  if (key) verifyLocal(session, origin, key)

  contents.on('will-navigate', (event, url) => {
    if (new URL(url).origin !== origin) event.preventDefault()
  })
  contents.setWindowOpenHandler(({ url }) => {
    if (browserUrl(url)) {
      void dialog.showMessageBox(win, {
        message: 'Open in your browser?',
        detail: url,
        buttons: ['Cancel', 'Open'],
        cancelId: 0,
      }).then(({ response }) => {
        if (response === 1) void shell.openExternal(url)
      })
    }
    return { action: 'deny' }
  })

  return win
}

const verifiedSessions = new WeakMap<Electron.Session, string>()

/** Authenticate each local document and asset before Chromium can execute it. */
function verifyLocal(session: Electron.Session, origin: string, key: string) {
  const signature = `${origin}\0${key}`
  if (verifiedSessions.get(session) === signature) return
  verifiedSessions.set(session, signature)
  const expected = new Map<number, string>()
  const filter = { urls: [origin + '/*'] }
  const requests = session.webRequest
  requests.onBeforeSendHeaders(filter, (details, callback) => {
    const challenge = randomBytes(32).toString('hex')
    expected.set(details.id, createHmac('sha256', key).update(challenge).digest('hex'))
    callback({
      requestHeaders: { ...details.requestHeaders, 'X-Corvori-Challenge': challenge },
    })
  })
  requests.onHeadersReceived(filter, (details, callback) => {
    const proof = Object.entries(details.responseHeaders ?? {}).find(([name]) =>
      name.toLowerCase() === 'x-corvori-proof'
    )?.[1][0]
    callback({ cancel: !proof || expected.get(details.id) !== proof })
    expected.delete(details.id)
  })
  requests.onErrorOccurred(filter, details => {
    expected.delete(details.id)
  })
}
