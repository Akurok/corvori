import type { DesktopBridge } from '@cv/core/desktop'
import { contextBridge, ipcRenderer } from 'electron'

const api: DesktopBridge = {
  info: () => ipcRenderer.invoke('desktop', 'info'),
  preference: (key, value) => ipcRenderer.invoke('desktop', 'preference', key, value),
  folder: () => ipcRenderer.invoke('desktop', 'folder'),
  changeServer: () => ipcRenderer.invoke('desktop', 'change'),
  check: () => ipcRenderer.invoke('desktop', 'check'),
  update: () => ipcRenderer.invoke('desktop', 'update'),
}
if (process.isMainFrame) contextBridge.exposeInMainWorld('corvori', api)
