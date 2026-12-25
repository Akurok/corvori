import type { BrowserShortcut, DesktopBridge, DesktopPrompt } from '@cv/core/desktop'
import { contextBridge, ipcRenderer } from 'electron'

const api: DesktopBridge = {
  browserView: bounds => ipcRenderer.invoke('desktop', 'browserView', bounds),
  onBrowserShortcut(listener) {
    const handle = (_: Electron.IpcRendererEvent, shortcut: BrowserShortcut) =>
      listener(shortcut)
    ipcRenderer.on('browser-shortcut', handle)
    return () => ipcRenderer.off('browser-shortcut', handle)
  },
  info: () => ipcRenderer.invoke('desktop', 'info'),
  preference: (key, value) => ipcRenderer.invoke('desktop', 'preference', key, value),
  folder: () => ipcRenderer.invoke('desktop', 'folder'),
  changeServer: () => ipcRenderer.invoke('desktop', 'change'),
  check: () => ipcRenderer.invoke('desktop', 'check'),
  update: () => ipcRenderer.invoke('desktop', 'update'),
  onPrompt(listener) {
    let active = true
    let pushed = false
    const handler = (_: Electron.IpcRendererEvent, prompt: DesktopPrompt | null) => {
      pushed = true
      listener(prompt)
    }
    ipcRenderer.on('prompt', handler)
    void ipcRenderer.invoke('desktop', 'prompt')
      .then((prompt: DesktopPrompt | null) => {
        if (active && !pushed && prompt) listener(prompt)
      })
      .catch(() => {})
    return () => {
      active = false
      ipcRenderer.off('prompt', handler)
    }
  },
  respondPrompt: (id, confirmed) =>
    ipcRenderer.invoke('desktop', 'prompt:respond', id, confirmed),
}
if (process.isMainFrame) contextBridge.exposeInMainWorld('corvori', api)
