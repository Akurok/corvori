import './preload'
import { contextBridge, ipcRenderer } from 'electron'

export type LauncherState = {
  message: string
  stage: string
  settings: boolean
  destination?: string
  cancel: boolean
  recovery: boolean
}

const launcher = {
  settings: () => ipcRenderer.invoke('desktop', 'settings'),
  connect: (server?: string) => ipcRenderer.invoke('desktop', 'connect', server),
  close: () => ipcRenderer.invoke('desktop', 'cancel'),
  quit: () => ipcRenderer.invoke('desktop', 'quit'),
  listen: (render: (state: LauncherState) => void) => {
    ipcRenderer.on('state', (_, state) => render(state))
  },
}

declare global {
  interface Window {
    launcher: typeof launcher
  }
}

contextBridge.exposeInMainWorld('launcher', launcher)
