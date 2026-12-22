import { colord } from 'colord'
import { type BrowserWindow, type BrowserWindowConstructorOptions, nativeTheme } from 'electron'

const height = 46

function overlay(dark: boolean) {
  return {
    height,
    color: '#00000000',
    symbolColor: dark ? '#e5e3eb' : '#27252c',
  }
}

/** Leave the system buttons over the client's draggable header. */
export function titlebar(): BrowserWindowConstructorOptions {
  return {
    autoHideMenuBar: true,
    backgroundColor: '#000000',
    titleBarStyle: 'hidden',
    titleBarOverlay: overlay(nativeTheme.shouldUseDarkColors),
    trafficLightPosition: { x: 16, y: 16 },
  }
}

export function configureTitlebar(win: BrowserWindow, remote: boolean) {
  const contents = win.webContents
  // Advertise the layout to both local and remote clients without a remote bridge.
  contents.setUserAgent(contents.getUserAgent() + ' CorvoriDesktop/' + process.platform)
  contents.on('did-change-theme-color', (_, color) => {
    if (!color) return
    win.setBackgroundColor(color)
    if (process.platform !== 'darwin') {
      win.setTitleBarOverlay(overlay(colord(color).isDark()))
    }
  })
  if (remote) {
    // Older servers have no desktop header. Keep the window draggable on reload.
    contents.on('dom-ready', () => {
      void contents.insertCSS(`
        html:not([data-desktop])::before {
          content: "";
          position: fixed;
          inset: 0 0 auto;
          height: ${height}px;
          z-index: 100;
          background: Canvas;
          app-region: drag;
        }
        html:not([data-desktop]) body { padding-top: ${height}px }
        html:not([data-desktop]) [data-slot="sidebar-panel"] {
          top: ${height}px;
          height: calc(100dvh - ${height}px);
        }
        html:not([data-desktop]) [data-slot="mobile-nav-toggle"] {
          top: ${height + 8}px;
        }
      `).catch(() => {})
    })
  }
}
