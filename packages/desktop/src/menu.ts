import { APP_NAME } from '@cv/core/const'
import { app, BrowserWindow, Menu, nativeImage, Tray } from 'electron'
import { execFile } from 'node:child_process'
import { join } from 'node:path'
import { promisify } from 'node:util'

const exec = promisify(execFile)

type MenuActions = {
  open(): void
  changeServer(): void
  settings(): void
  quit(): void
}

/** Check whether a Linux panel can display the tray. */
export async function trayHostAvailable() {
  if (process.platform !== 'linux') return true

  const watcher = 'org.kde.StatusNotifierWatcher'
  try {
    const { stdout } = await exec('gdbus', [
      'call',
      '--session',
      '--dest',
      watcher,
      '--object-path',
      '/StatusNotifierWatcher',
      '--method',
      'org.freedesktop.DBus.Properties.Get',
      watcher,
      'IsStatusNotifierHostRegistered',
    ], { timeout: 1000 })
    return stdout.trim() === '(<true>,)'
  } catch {
    return false
  }
}

export function installMenu({ open, changeServer, settings, quit }: MenuActions) {
  const menu = Menu.buildFromTemplate([
    { label: `Open ${APP_NAME}`, click: open },
    { label: 'Change server', click: changeServer },
    { label: 'Desktop settings', click: settings },
    { label: 'Quit', click: quit },
  ])
  Menu.setApplicationMenu(
    Menu.buildFromTemplate([
      { label: APP_NAME, submenu: menu },
      { role: 'editMenu' },
      viewMenu(),
    ]),
  )
  return createTray(menu, open)
}

function createTray(menu: Menu, open: () => void) {
  try {
    const icon = nativeImage.createFromPath(join(app.getAppPath(), 'icon.png'))
    if (!icon.isEmpty()) {
      const tray = new Tray(icon.resize({ width: 20, height: 20 }))
      tray.setContextMenu(menu)
      tray.setToolTip(APP_NAME)
      tray.on('click', open)
      return tray
    }
  } catch {
    // A tray is optional on desktops without a notification area.
    return undefined
  }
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
