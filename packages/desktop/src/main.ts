import { type Preferences, preferences } from '@cv/core/desktop'
import { app, BrowserWindow, dialog, ipcMain, shell, type Tray } from 'electron'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import type { LauncherState } from './launcher'
import { installMenu } from './menu'
import { loopback, remoteOrigin } from './policy'
import { type Ready, startRunner, StartupError } from './runner'
import { info, profile, save, saved, setLogin } from './settings'
import { configureTitlebar, titlebar } from './titlebar'
import { check, update } from './updates'
import { workspace } from './windows'

const page = join(app.getAppPath(), 'renderer', 'index.html')
let tray: Tray | undefined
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
  sendState()
  if (!background || message || settings) {
    control.show()
    control.focus()
  }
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
    if (!tray || process.platform === 'linux') win.minimize()
    else win.hide()
  })
}

async function createLauncher() {
  control = new BrowserWindow({
    ...titlebar(),
    width: 528,
    height: 626,
    show: false,
    title: 'Corvori',
    webPreferences: {
      preload: join(app.getAppPath(), 'launcher.cjs'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      partition: 'launcher',
    },
  })
  configureTitlebar(control, false)
  close(control)
  control.webContents.on('will-navigate', event => event.preventDefault())
  control.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  ipcMain.handle('desktop', handle)
  await control.loadFile(page)
  control.webContents.on('did-finish-load', sendState)
}

async function start() {
  await createLauncher()
  tray = installMenu({
    open,
    changeServer: () => show(),
    settings: () => show('', true),
    quit: () => void quit(),
  })
  background = !!tray && saved.minimized === true && !!saved.mode
  void check().catch(() => {})
  if (saved.mode === 'local') await transition(() => startLocal())
  else if (saved.mode === 'remote' && destination) {
    await transition(() => connect(destination))
  } else show()
}

async function question(message: string, detail: string, action: string) {
  const { response } = await dialog.showMessageBox({
    message,
    detail,
    buttons: ['Cancel', action],
    cancelId: 0,
    defaultId: 0,
  })
  return response === 1
}

async function allowStop(action: string) {
  if (!runner) return true
  const busy = await runner.busy()
  if (busy === false) return true
  return question(busy ? 'Work is still running' : 'Could not check for active work',
    'Stopping the local server may interrupt agents, commands or scheduled tasks and disconnect other devices.',
    action + ' anyway')
}

function discardView() {
  if (view && !view.isDestroyed()) {
    save({ bounds: view.getNormalBounds() })
    view.destroy()
  }
  view = undefined
}

async function stop(snapshot = false) {
  discardView()
  local = undefined
  const owned = runner
  if (!owned) return
  stage = snapshot ? 'Backing up workspace…' : 'Shutting down...'
  show()
  try {
    await owned.stop(snapshot)
  } finally {
    if (owned === runner) runner = undefined
  }
}

let quitTask: Promise<void> | undefined

function quit() {
  return quitTask ??= (async () => {
    quitting = true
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
  const message = error instanceof Error ? error.message : 'Could not start Corvori.'
  if (!control) {
    dialog.showErrorBox('Corvori', message)
    app.exit(1)
    return
  }
  show(previous ? previous + ' — ' + message : message)
  const address = error instanceof StartupError ? error.address : undefined
  if (address && /^http:\/\/127\.0\.0\.1:\d+$/.test(address)) {
    void question('Corvori is running in a terminal', address, 'Open in browser').then(
      ok => {
        if (ok) void shell.openExternal(address)
      },
    )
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

async function display(origin: string, key?: string) {
  const win = workspace(origin, saved.bounds, key)
  view = win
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
  try {
    await win.loadURL(origin)
    if (view !== win || quitting) return
    stage = ''
    control.hide()
    if (!background) open()
    else if (process.platform === 'linux') {
      win.show()
      win.minimize()
    }
  } catch {
    if (view === win) discardView()
    throw new Error(
      'Connection failed. Check the address and certificate, then retry or use this computer.',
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
    local = ready
  }

  await display(loopback(local.port), local.key)
  if (view) {
    save({
      mode: 'local',
      lanEnabled: lan ?? preferences(saved).lanEnabled,
      pendingLan: undefined,
    })
  }
}

async function connect(input?: string) {
  if (input === undefined) return startLocal()
  const origin = remoteOrigin(input)
  if (origin.startsWith('http:')) {
    const warning =
      'Plain HTTP exposes passwords, sessions and conversations to anyone intercepting traffic. Desktop notifications may be unavailable.'
    if (!await question('Connect to ' + origin + '?', warning, 'Connect anyway')) {
      background = false
      show()
      return
    }
  }
  if (runner) {
    const confirmed = await question(
      'Stop the local server?',
      'Local tasks will stop and LAN clients will disconnect.',
      'Switch server',
    )
    if (!confirmed || !await allowStop('Switch')) return
  }
  destination = origin
  await stop()
  if (quitting) return
  stage = 'Connecting to ' + origin
  show()
  await display(origin)
  if (view) save({ mode: 'remote', remote: origin })
}

async function preference(key: keyof Preferences, value: boolean) {
  const known = typeof key === 'string' && Object.hasOwn(preferences({}), key)
  if (!known || typeof value !== 'boolean') {
    throw new Error('Invalid preference')
  }
  if (key === 'login') setLogin(value)
  if (key !== 'lanEnabled') {
    save({ [key]: value })
    return
  }
  if (!local) throw new Error('Only available on this computer.')
  await transition(async () => {
    if (!await allowStop('Restart') || quitting) return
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

async function prepareUpdate() {
  if (!await allowStop('Restart') || quitting) return false
  await stop(true)
  return true
}

async function handle(
  event: Electron.IpcMainInvokeEvent,
  action: string,
  ...args: unknown[]
) {
  if (trustedSender(event) === 'launcher') {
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
      return preference(args[0] as keyof Preferences, args[1] as boolean)
    case 'change':
      return show()
    case 'check':
      return check()
    case 'update':
      return transition(() =>
        update(prepareUpdate, () => {
          quitting = true
        })
      )
    default:
      throw new Error('Unknown desktop operation')
  }
}
