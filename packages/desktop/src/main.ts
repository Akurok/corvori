import { type Preferences, preferences } from '@cv/core/desktop'
import { app, BrowserWindow, dialog, ipcMain, Menu, nativeImage, shell, Tray } from 'electron'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { loopback, remoteOrigin } from './policy'
import { type Ready, startRunner, StartupError } from './runner'
import { info, profile, save, saved, setLogin } from './settings'
import { titlebar } from './titlebar'
import { check, update } from './updates'
import { workspace } from './windows'

const page = join(app.getAppPath(), 'index.html')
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

function show(message = '', settings = false) {
  if (!control || control.isDestroyed()) return
  control.webContents.send('state', {
    message,
    stage,
    settings,
    destination,
    cancel: !!view,
    retry: !!message,
    recovery: saved.pendingLan !== undefined,
  })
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

async function start() {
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
  close(control)
  control.webContents.on('will-navigate', event => event.preventDefault())
  control.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  ipcMain.handle('desktop', handle)
  await control.loadFile(page)
  const menu = Menu.buildFromTemplate([
    { label: 'Open Corvori', click: open },
    { label: 'Change server', click: () => show() },
    { label: 'Desktop settings', click: () => show('', true) },
    { label: 'Quit', click: () => void quit() },
  ])
  Menu.setApplicationMenu(
    Menu.buildFromTemplate([
      { label: 'Corvori', submenu: menu },
      { role: 'editMenu' },
      viewMenu(),
    ]),
  )
  try {
    const icon = nativeImage.createFromPath(join(app.getAppPath(), 'icon.png'))
    if (!icon.isEmpty()) {
      tray = new Tray(icon.resize({ width: 20, height: 20 }))
      tray.setContextMenu(menu)
      tray.setToolTip('Corvori')
      tray.on('click', open)
    }
  } catch {
    tray = undefined
  }
  background = !!tray && saved.minimized === true && !!saved.mode
  void check().catch(() => {})
  if (saved.mode === 'local') await transition(() => startLocal())
  else if (saved.mode === 'remote' && destination) {
    await transition(() => connect(destination))
  } else show()
}

function viewMenu(): Electron.MenuItemConstructorOptions {
  return {
    label: 'View',
    submenu: [
      { role: 'reload' },
      { role: 'forceReload' },
      {
        label: 'Toggle Developer Tools',
        accelerator: process.platform === 'darwin' ? 'Alt+Command+I' : 'Ctrl+Shift+I',
        click: (_, win) => {
          if (!(win instanceof BrowserWindow)) return
          const contents = win.webContents
          if (contents.isDevToolsOpened()) contents.closeDevTools()
          else contents.openDevTools({ mode: 'detach' })
        },
      },
      { type: 'separator' },
      { role: 'resetZoom' },
      { role: 'zoomIn' },
      { role: 'zoomOut' },
      { type: 'separator' },
      { role: 'togglefullscreen' },
    ],
  }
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
  local = undefined
}
async function stop(snapshot = false) {
  discardView()
  const owned = runner
  if (!owned) return
  stage = snapshot ? 'Backing up workspace…' : 'Stopping local services…'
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

async function startLocal(lan?: boolean) {
  if (local && view && lan === undefined) {
    control.hide()
    open()
    return
  }
  if (runner && local && lan === undefined) {
    await display(loopback(local.port), local.key)
    return
  }
  if (runner) await stop()
  else discardView()
  if (quitting) return
  stage = 'Starting local services…'
  show()
  const owned = startRunner(next => {
    stage = next
    show()
  }, error => {
    if (owned === runner) {
      runner = undefined
      discardView()
      failure(error)
    }
  }, lan)
  runner = owned
  let ready: Ready
  try {
    ready = await owned.ready
  } catch (error) {
    if (runner === owned) runner = undefined
    throw error
  }
  if (quitting || runner !== owned) return
  if (ready.setup) background = false
  local = ready
  await display(loopback(ready.port), ready.key)
  if (view) {
    save({
      mode: 'local',
      lanEnabled: lan ?? (saved.pendingLan !== false && saved.lanEnabled === true),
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
    if (
      !await question('Stop the local server?',
        'Local tasks will stop and LAN clients will disconnect.', 'Switch server')
    ) return
    if (!await allowStop('Switch')) return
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
  if (
    typeof key !== 'string' || typeof value !== 'boolean'
    || !Object.hasOwn(preferences({}), key)
  ) {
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

async function handle(
  event: Electron.IpcMainInvokeEvent,
  action: string,
  ...args: unknown[]
) {
  const frame = event.senderFrame
  if (!frame || frame !== event.sender.mainFrame) throw new Error('Unknown frame')
  const launcher = event.sender === control.webContents
    && frame.url === pathToFileURL(page).href
  const trusted = local && event.sender === view?.webContents
    && new URL(frame.url).origin === loopback(local.port)
  if (!launcher && !trusted) throw new Error('Untrusted sender')
  if (launcher) {
    if (action === 'quit') return quit()
    if (action === 'cancel' && view) {
      control.hide()
      return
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
        update(async () => {
          if (!await allowStop('Restart') || quitting) return false
          await stop(true)
          return true
        }, () => {
          quitting = true
        })
      )
    default:
      throw new Error('Unknown desktop operation')
  }
}
