import { app, BrowserWindow, Menu, nativeImage, Tray } from 'electron'
import { join } from 'node:path'

type MenuActions = {
  open(): void
  changeServer(): void
  settings(): void
  quit(): void
}

export function installMenu({ open, changeServer, settings, quit }: MenuActions) {
  const menu = Menu.buildFromTemplate([
    { label: 'Open Corvori', click: open },
    { label: 'Change server', click: changeServer },
    { label: 'Desktop settings', click: settings },
    { label: 'Quit', click: quit },
  ])
  Menu.setApplicationMenu(
    Menu.buildFromTemplate([
      { label: 'Corvori', submenu: menu },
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
      tray.setToolTip('Corvori')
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
