import { APP_NAME } from '@cv/core/const'
import { type DesktopPromptRequest, type Preferences, preferences } from '@cv/core/desktop'
import { app, BrowserWindow, dialog, ipcMain, shell, type Tray } from 'electron'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { captureBrowser, connectBrowserHost, positionBrowser, stopBrowserHost } from './browser/host'
import type { LauncherState } from './launcher'
import { installMenu, trayHostAvailable } from './menu'
import { loopback, remoteOrigin } from './policy'
import { allowStopPrompt, createPromptManager, httpServerPrompt, switchServerPrompt, terminalRunningPrompt } from './prompts'
import { type Ready, startRunner, StartupError } from './runner'
import { info, profile, save, saved, setLogin } from './settings'
import { configureLauncherWindow, launcherOptions } from './titlebar'
import { check, update } from './updates'
import { restoreWindow, sameOriginUrl, workspace } from './windows'

const LAUNCHER_WIDTH = 440
const LAUNCHER_HEIGHT = 580

const page = join(app.getAppPath(), 'renderer', 'index.html')
let tray: Tray | undefined
let canHideToTray = false
let control: BrowserWindow
let view: BrowserWindow | undefined
let runner: ReturnType<typeof startRunner> | undefined
let local: Ready | undefined
let quitting = false
let changing = false
let background = false
let destination = saved.remote
let stage = ''
let launcherState: LauncherState | undefined

app.commandLine.appendSwitch('disable-quic')
app.commandLine.appendSwitch('force-webrtc-ip-handling-policy', 'disable_non_proxied_udp')
app.setPath('userData', join(profile.root, app.isPackaged ? 'desktop' : 'desktop-dev'))
if (!app.requestSingleInstanceLock()) app.quit()
else {
  app.on('second-instance', open)
  app.on('activate', open)
  app.on('before-quit', event => {
    if (quitting) return
    event.preventDefault()
    void quit()
  })
  void app.whenReady().then(start).catch(failure)
}

function open() {
  background = false
  const win = control?.isVisible() ? control : view ?? control
  if (!win) return
  if (win.isDestroyed()) return
  reveal(win)
}

function reveal(win: BrowserWindow) {
  if (win.isMinimized()) win.restore()
  win.show()
  win.focus()
}

function sendState() {
  if (launcherState) control.webContents.send('state', launcherState)
}

function show(message = '', settings = false) {
  if (!control || control.isDestroyed()) return
  launcherState = {
    message,
    stage,
    settings,
    destination,
    recovery: saved.pendingLan !== undefined,
  }
  control.setTitle(settings ? 'Desktop settings' : `${APP_NAME} Launcher`)
  sendState()
  if (!background || message || settings) reveal(control)
}

function changeServer() {
  background = false
  show()
}

function close(win: BrowserWindow) {
  win.on('close', event => {
    if (quitting) return
    event.preventDefault()
    if (win === control && view) {
      control.hide()
      return
    }
    if (!preferences(saved).tray) return void quit()
    if (win === control && stage) background = true
    if (canHideToTray) win.hide()
    else win.minimize()
  })
}

async function createLauncher() {
  const win = new BrowserWindow({
    ...launcherOptions(LAUNCHER_WIDTH, LAUNCHER_HEIGHT),
    show: false,
    title: `${APP_NAME} Launcher`,
    webPreferences: {
      preload: join(app.getAppPath(), 'launcher.cjs'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      partition: 'launcher',
    },
  })
  configureLauncherWindow(win)
  close(win)
  win.webContents.on('will-navigate', event => event.preventDefault())
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  win.webContents.on('did-finish-load', () => {
    if (control === win) sendState()
  })
  await win.loadFile(page)
  return win
}

async function start() {
  ipcMain.handle('desktop', handle)
  control = await createLauncher()
  const trayHost = await trayHostAvailable()
  tray = installMenu({
    open,
    changeServer,
    settings: () => show('', true),
    quit: () => void quit(),
  })
  canHideToTray = !!tray && trayHost
  background = saved.minimized === true && !!saved.mode
  void check().catch(() => {})
  if (saved.mode === 'local') await transition(() => startLocal())
  else if (saved.mode === 'remote' && destination) {
    await transition(() => connect(destination))
  } else show()
}

async function nativePrompt(request: DesktopPromptRequest) {
  const { response } = await dialog.showMessageBox({
    message: request.title,
    detail: request.description,
    buttons: [request.cancelText ?? 'Cancel', request.confirmText],
    cancelId: 0,
    defaultId: 0,
  })
  return response === 1
}

const prompts = createPromptManager(nativePrompt)

type PromptSurface = 'launcher' | 'workspace'

function promptTarget(preferred: PromptSurface) {
  const activeView = preferred === 'workspace' && local ? view : undefined
  if (activeView && !activeView.isDestroyed() && activeView.isVisible()) {
    reveal(activeView)
    return activeView
  }
  if (control && !control.isDestroyed()) {
    background = false
    if (!launcherState) show()
    else reveal(control)
    return control
  }
  return undefined
}

function ask(preferred: PromptSurface, request: DesktopPromptRequest) {
  return prompts.ask(promptTarget(preferred), request)
}

async function allowStop(action: string, target: PromptSurface) {
  if (!runner) return true
  const busy = await runner.busy()
  return busy === false || ask(target, allowStopPrompt(busy, action))
}

async function confirmSwitchServer() {
  if (!runner) return true
  return ask('launcher', switchServerPrompt(await runner.busy()))
}

function discardView() {
  if (view && !view.isDestroyed()) {
    save({ bounds: view.getNormalBounds() })
    view.destroy()
  }
  view = undefined
}

async function stop(snapshot = false) {
  const showProgress = !quitting
    || [control, view].some(win => win?.isVisible() && !win.isMinimized())
  discardView()
  local = undefined
  const owned = runner
  if (!owned) return
  stage = snapshot ? 'Backing up workspace…' : 'Shutting down...'
  if (showProgress) show()
  try {
    await owned.stop(snapshot)
  } finally {
    stopBrowserHost()
    if (owned === runner) runner = undefined
  }
}

let quitTask: Promise<void> | undefined

function quit() {
  return quitTask ??= (async () => {
    quitting = true
    prompts.cancelAll()
    try {
      await stop()
      app.quit()
    } catch (error) {
      quitting = false
      failure(error)
      quitTask = undefined
    }
  })()
}

function failure(error: unknown) {
  if (quitting) return
  const previous = stage
  stage = ''
  background = false
  const message = error instanceof Error ? error.message : `Could not start ${APP_NAME}.`
  if (!control) {
    dialog.showErrorBox(APP_NAME, message)
    app.exit(1)
    return
  }
  show(previous ? previous + ' — ' + message : message)
  const address = error instanceof StartupError ? error.address : undefined
  if (address && /^http:\/\/127\.0\.0\.1:\d+$/.test(address)) {
    void ask('launcher', terminalRunningPrompt(address)).then(ok => {
      if (ok) void shell.openExternal(address)
    })
  }
}

async function transition(task: () => Promise<void>) {
  if (changing || quitting) return
  changing = true
  try {
    await task()
  } catch (error) {
    failure(error)
  } finally {
    changing = false
  }
}

function attachWorkspace(win: BrowserWindow, key?: string) {
  close(win)
  win.on('page-title-updated', event => {
    if (!key) event.preventDefault()
  })
  win.webContents.on('render-process-gone', () => {
    if (view === win) {
      discardView()
      failure(new Error('Workspace closed unexpectedly. Reconnect to continue.'))
    }
  })
}

async function recreateWorkspace(focus: boolean) {
  const previous = view
  if (!previous || previous.isDestroyed()) return
  const origin = local ? loopback(local.port) : destination
  if (!origin) return
  const key = local?.key
  const bounds = previous.getNormalBounds()
  const state = {
    visible: previous.isVisible(),
    minimized: previous.isMinimized(),
    maximized: previous.isMaximized(),
  }
  const next = workspace(origin, bounds, key, preferences(saved).nativeDecorations)
  attachWorkspace(next, key)
  try {
    await next.loadURL(sameOriginUrl(previous.webContents.getURL(), origin))
  } catch (error) {
    next.destroy()
    throw error
  }
  if (quitting || view !== previous) return next.destroy()
  view = next
  save({ bounds })
  restoreWindow(next, state, focus)
  if (!previous.isDestroyed()) previous.destroy()
}

async function applyDecorations(fromControl: boolean) {
  await recreateWorkspace(!fromControl)
  if (fromControl && control.isVisible() && !control.isMinimized()) {
    control.focus()
  }
}

async function display(origin: string, key?: string) {
  const win = workspace(origin, saved.bounds, key, preferences(saved).nativeDecorations)
  view = win
  attachWorkspace(win, key)
  try {
    await win.loadURL(origin)
    if (view !== win || quitting) return
    stage = ''
    control.hide()
    if (!background) open()
    else if (!canHideToTray) {
      win.show()
      win.minimize()
    }
  } catch {
    if (view === win) discardView()
    throw new Error(
      'Connection failed. Check the address and certificate, then retry.',
    )
  }
}

async function launchRunner(lan?: boolean) {
  // Keep the runner's detailed stage for startup errors only.
  let startupStage = stage
  const owned = startRunner(next => {
    startupStage = next
  }, error => {
    if (owned === runner) {
      runner = undefined
      local = undefined
      discardView()
      failure(error)
    }
  }, lan)
  runner = owned
  try {
    const ready = await owned.ready
    if (!quitting && runner === owned) return ready
  } catch (error) {
    if (runner === owned) {
      runner = undefined
      stage = startupStage
    }
    throw error
  }
}

async function startLocal(lan?: boolean) {
  if (local && view && lan === undefined) {
    control.hide()
    open()
    return
  }

  // Reopen a crashed renderer without interrupting the running services.
  if (!local || lan !== undefined || saved.pendingLan !== undefined) {
    await stop()
    if (quitting) return
    stage = 'Starting up...'
    show()
    const ready = await launchRunner(lan)
    if (!ready) return
    if (ready.setup) background = false
    if (ready.nativeBrowserToken && ready.sidecarPort) {
      await connectBrowserHost(ready.sidecarPort, ready.nativeBrowserToken, ready.dataDir)
    }
    local = ready
  }

  await display(loopback(local.port), local.key)
  if (view) {
    save({
      mode: 'local',
      lanEnabled: local.lanEnabled,
      pendingLan: undefined,
    })
  }
}

async function connect(input?: string) {
  if (input === undefined) return startLocal()
  const origin = remoteOrigin(input)
  if (origin.startsWith('http:') && !await ask('launcher', httpServerPrompt(origin))) {
    background = false
    show()
    return
  }
  if (!await confirmSwitchServer()) return
  destination = origin
  await stop()
  if (quitting) return
  stage = 'Connecting to ' + origin
  show()
  await display(origin)
  if (view) save({ mode: 'remote', remote: origin })
}

async function preference(
  key: keyof Preferences,
  value: boolean,
  sender: 'launcher' | 'workspace',
) {
  const known = typeof key === 'string' && Object.hasOwn(preferences({}), key)
  if (!known || typeof value !== 'boolean') {
    throw new Error('Invalid preference')
  }
  if (key === 'login') setLogin(value)
  if (key === 'nativeDecorations') {
    await transition(async () => {
      save({ nativeDecorations: value })
      await applyDecorations(sender === 'launcher')
    })
    return
  }
  if (key !== 'lanEnabled') {
    save({ [key]: value })
    return
  }
  if (!local) throw new Error('Only available on this computer.')
  if (local.publicDeployment) {
    throw new Error('Network sharing is disabled when a public URL is configured.')
  }
  await transition(async () => {
    if (!await allowStop('Restart', sender) || quitting) return
    save({ pendingLan: value })
    await startLocal(value)
  })
}

function trustedSender(event: Electron.IpcMainInvokeEvent) {
  const frame = event.senderFrame
  if (!frame || frame !== event.sender.mainFrame) throw new Error('Unknown frame')
  const launcher = event.sender === control.webContents
    && frame.url === pathToFileURL(page).href
  if (launcher) return 'launcher'
  const trusted = local && event.sender === view?.webContents
    && new URL(frame.url).origin === loopback(local.port)
  if (!trusted) throw new Error('Untrusted sender')
  return 'workspace'
}

async function prepareUpdate(target: PromptSurface) {
  if (!await allowStop('Restart', target) || quitting) return false
  await stop(true)
  return true
}

async function handle(
  event: Electron.IpcMainInvokeEvent,
  action: string,
  ...args: unknown[]
) {
  const sender = trustedSender(event)
  if (action === 'browserView' && sender === 'workspace' && view) {
    return positionBrowser(view, args[0])
  }
  if (action === 'browserCapture' && sender === 'workspace' && view) {
    return captureBrowser(view, args[0])
  }
  if (sender === 'launcher') {
    if (action === 'quit') return quit()
    if (action === 'settings') return show('', true)
    if (action === 'cancel') {
      if (!view && launcherState?.settings) return show()
      return control.close()
    }
    if (action === 'connect') {
      return transition(() => connect(args[0] as string | undefined))
    }
  }
  switch (action) {
    case 'info':
      return info(local)
    case 'folder': {
      const error = await shell.openPath(info(local).dataDir)
      if (error) throw new Error(error)
      return
    }
    case 'preference':
      return preference(args[0] as keyof Preferences, args[1] as boolean, sender)
    case 'change':
      return changeServer()
    case 'check':
      return check()
    case 'prompt':
      return prompts.current(event.sender)
    case 'prompt:respond':
      return prompts.respond(
        event.sender,
        args[0] as number,
        args[1] as boolean,
      )
    case 'update':
      return transition(() =>
        update(
          () => prepareUpdate(sender),
          () => {
            quitting = true
          },
          request => ask(sender, request),
        )
      )
    default:
      throw new Error('Unknown desktop operation')
  }
}
