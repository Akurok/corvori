import { browserUrl } from '@cv/core/browser'
import type { BrowserShortcut } from '@cv/core/desktop'
import { type BrowserWindow, clipboard, Menu, type MenuItemConstructorOptions, type WebContents } from 'electron'

function pageMenu(
  page: WebContents,
  info: Electron.ContextMenuParams,
  open: (url: string) => void,
) {
  const items: MenuItemConstructorOptions[] = []
  const { linkURL, isEditable, editFlags, selectionText } = info

  if (browserUrl(linkURL)) {
    if (linkURL.length <= 4096) {
      items.push({ label: 'Open link in new tab', click: () => open(linkURL) })
    }
    items.push({ label: 'Copy link address', click: () => clipboard.writeText(linkURL) })
  }
  if (isEditable) {
    items.push({ label: 'Cut', enabled: editFlags.canCut, click: () => page.cut() })
  }
  if (isEditable || selectionText) {
    items.push({ label: 'Copy', enabled: editFlags.canCopy, click: () => page.copy() })
  }
  if (isEditable) {
    items.push({ label: 'Paste', enabled: editFlags.canPaste, click: () => page.paste() })
  }
  if (items.length) {
    return items
  }

  const history = page.navigationHistory

  return [
    { label: 'Back', enabled: history.canGoBack(), click: () => history.goBack() },
    {
      label: 'Forward',
      enabled: history.canGoForward(),
      click: () => history.goForward(),
    },
    { label: 'Reload', click: () => page.reload() },
  ]
}

function shortcut(win: BrowserWindow, command: BrowserShortcut) {
  win.webContents.focus()
  win.webContents.send('browser-shortcut', command)
}

type Target = { win: BrowserWindow; token: string }

export function installBrowserControls(
  page: WebContents,
  current: () => Target | undefined,
) {
  page.on('context-menu', (_, info) => {
    const target = current()
    if (!target) return
    const { win, token } = target
    const menu = pageMenu(page, info, url => {
      if (current()?.token === token) shortcut(win, { action: 'open', url, token })
    })
    Menu.buildFromTemplate(menu).popup({ window: win })
  })
  page.on('before-input-event', (event, input) => {
    const target = current()
    if (!target || input.type !== 'keyDown') return
    const mac = process.platform === 'darwin'
    const primary = mac ? input.meta : input.control
    const key = input.key.toLowerCase()
    const history = page.navigationHistory
    if (primary && key === 'l') {
      shortcut(target.win, { action: 'address', token: target.token })
    } else if (primary && key === 'r') {
      if (input.shift) page.reloadIgnoringCache()
      else page.reload()
    } else if ((mac && primary && key === '[') || (input.alt && key === 'arrowleft')) {
      if (history.canGoBack()) history.goBack()
    } else if ((mac && primary && key === ']') || (input.alt && key === 'arrowright')) {
      if (history.canGoForward()) history.goForward()
    } else return
    event.preventDefault()
  })
}
