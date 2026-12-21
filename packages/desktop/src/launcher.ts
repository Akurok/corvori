import './preload'
import { contextBridge, ipcRenderer } from 'electron'

contextBridge.exposeInMainWorld('launcher', {
  connect: (server?: string) => ipcRenderer.invoke('desktop', 'connect', server),
  close: () => ipcRenderer.invoke('desktop', 'cancel'),
  quit: () => ipcRenderer.invoke('desktop', 'quit'),
  listen: (render: (state: unknown) => void) =>
    ipcRenderer.on('state', (_, state) => render(state)),
})
