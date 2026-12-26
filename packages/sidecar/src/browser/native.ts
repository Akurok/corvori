import type { BrowserObservation } from '@cv/core/browser'
import { browserHostPath, type Emit, engineResponse, type Run } from '@cv/core/browser-engine'
import { randomUUID } from 'node:crypto'
import type { IncomingMessage } from 'node:http'
import type { Duplex } from 'node:stream'
import type { WebSocket, WebSocketServer } from 'ws'

const listeners = new Map<string, Emit>()
const waiting = new Map<string, (result?: BrowserObservation, error?: boolean) => void>()
let connection: WebSocket | undefined

export const desktopEnabled = !!process.env.CORVORI_NATIVE_BROWSER

let secret = process.env.CORVORI_NATIVE_BROWSER
delete process.env.CORVORI_NATIVE_BROWSER

export function acceptDesktop(
  server: WebSocketServer,
  request: IncomingMessage,
  socket: Duplex,
  head: Buffer,
) {
  if (
    !secret || request.url !== browserHostPath
    || request.headers.authorization !== 'Bearer ' + secret || request.headers.origin
  ) return false

  secret = undefined
  server.handleUpgrade(request, socket, head, ws => {
    connection = ws
    ws.on('error', () => ws.terminate())
    ws.on('close', () => {
      connection = undefined
      for (const finish of waiting.values()) finish(undefined, true)
      for (const emit of listeners.values()) emit({ kind: 'crash' })
      listeners.clear()
    })
    ws.on('message', raw => {
      try {
        const msg = engineResponse.parse(JSON.parse(raw.toString()))
        if ('event' in msg) listeners.get(msg.key)?.(msg.event)
        else waiting.get(msg.id)?.(msg.value, msg.error)
      } catch {
        ws.terminate()
      }
    })
  })

  return true
}

export function desktopRunner(key: string, emit?: Emit): Run {
  if (emit) listeners.set(key, emit)
  return command => new Promise<BrowserObservation | undefined>((resolve, reject) => {
    if (command.kind === 'destroy') listeners.delete(key)
    if (!connection || connection.readyState !== 1) {
      listeners.delete(key)
      return reject(new Error('Desktop browser disconnected'))
    }
    const id = randomUUID()
    const timer = setTimeout(() => finish(undefined, true), 20000)
    function finish(result?: BrowserObservation, error?: boolean) {
      waiting.delete(id)
      clearTimeout(timer)
      if (error) reject(new Error('Desktop operation failed'))
      else resolve(result)
    }
    waiting.set(id, finish)
    connection.send(JSON.stringify({ key, id, command }))
  })
}

export function stopDesktop() {
  connection?.terminate()
}
