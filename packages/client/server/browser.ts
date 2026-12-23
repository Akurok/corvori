import type { Server } from 'node:http'
import type { Plugin } from 'vite'
import { WebSocket, WebSocketServer } from 'ws'
import { browserPath } from '../../core/src/browser.ts'

/** Forward only browser sessions. The sidecar validates a fresh ticket before sending data. */
export function attachBrowserProxy(
  server: Pick<Server, 'on'>,
  port = process.env.CORVORI_BROWSER_PORT ?? '3212',
) {
  const wss = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 })
  server.on('upgrade', (req, socket, head) => {
    if (req.url !== browserPath) return
    const origin = URL.parse(req.headers.origin ?? '')
    if (
      !origin || !['https:', 'http:'].includes(origin.protocol)
      || origin.host !== req.headers.host
    ) {
      socket.destroy()
      return
    }
    wss.handleUpgrade(req, socket, head, client => {
      const host = new WebSocket('ws://127.0.0.1:' + port + browserPath)
      const close = () => {
        host.terminate()
        client.terminate()
      }
      for (const peer of [client, host]) {
        peer.on('error', close)
        peer.on('close', close)
      }
      client.on('message', data => {
        if (host.readyState === WebSocket.CONNECTING) {
          host.once('open', () => host.send(data))
        } else if (host.readyState === WebSocket.OPEN) host.send(data)
      })
      host.on('message', (data, binary) => {
        if (!binary || client.bufferedAmount < 512_000) client.send(data, { binary })
      })
    })
  })
}

export function browserProxyPlugin(): Plugin {
  return {
    name: 'browser-stream',
    configureServer({ httpServer }) {
      if (httpServer) attachBrowserProxy(httpServer as Server)
    },
    configurePreviewServer({ httpServer }) {
      attachBrowserProxy(httpServer as Server)
    },
  }
}
