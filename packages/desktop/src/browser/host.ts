import { browserHostPath, engineRequest, type Placement, placement } from '@cv/core/browser-engine'
import { type BrowserWindow, session } from 'electron'
import { isAbsolute, join, relative } from 'node:path'
import { WebSocket } from 'ws'
import type { z } from 'zod'
import { Guest } from './guest'

type Request = z.infer<typeof engineRequest>
const guests = new Map<string, Guest>()
const sessions = new Map<string, Electron.Session>()
let displayed: Guest | undefined
let connection: WebSocket | undefined

function inside(root: string, path: string) {
  const rest = relative(root, path)
  return !!rest && !rest.startsWith('..') && !isAbsolute(rest)
}

async function partition(path: string, port: number) {
  const profile = session.fromPath(path)
  sessions.set(path, profile)
  profile.setPermissionCheckHandler(() => false)
  profile.setPermissionRequestHandler((_, __, done) => done(false))
  profile.setDevicePermissionHandler(() => false)
  profile.removeAllListeners('will-download')
  profile.on('will-download', event => event.preventDefault())
  profile.webRequest.onBeforeRequest((request, done) => {
    const guest = guests.get(String(request.webContentsId))
    const allowed = guest?.allow(request.url, request.resourceType === 'mainFrame')
    done({ cancel: !allowed })
  })
  await profile.setProxy({
    mode: 'fixed_servers',
    proxyRules: 'http://127.0.0.1:' + port,
    proxyBypassRules: '<-loopback>',
  })
  return profile
}

async function clear(root: string) {
  for (const [path, profile] of sessions) {
    if (!inside(root, path)) continue
    await profile.closeAllConnections()
    await profile.clearAuthCache()
    await profile.clearData()
    sessions.delete(path)
  }
}

function destroyAll() {
  for (const guest of guests.values()) guest.destroy()
  guests.clear()
  displayed = undefined
}

export function positionBrowser(win: BrowserWindow, raw: unknown) {
  const area = placement.safeParse(raw).data
  const guest = area && findGuest(area)
  if (displayed !== guest) displayed?.hide()
  displayed = guest
  if (!guest || !area) return false
  const zoom = win.webContents.getZoomFactor()
  const [width, height] = win.getContentSize()
  const scaled = {
    token: area.token,
    x: Math.round(area.x * zoom),
    y: Math.round(area.y * zoom),
    width: Math.round(area.width * zoom),
    height: Math.round(area.height * zoom),
  }
  if (scaled.x + scaled.width > width + 1 || scaled.y + scaled.height > height + 1) {
    guest.hide()
    return false
  }
  guest.show(win, scaled)
  return true
}

/** Capture a snapshot of the displayed guest matching the grant token. */
export async function captureBrowser(win: BrowserWindow, raw: unknown) {
  if (typeof raw !== 'string') return
  const guest = displayed
  if (!guest || !guest.grants.has(raw)) return
  return guest.capture(win)
}

function findGuest(area: Placement) {
  return Array.from(guests.values()).find(guest => guest.grants.has(area.token))
}

export function stopBrowserHost() {
  connection?.close()
  connection = undefined
  destroyAll()
}

export async function connectBrowserHost(port: number, token: string, dataDir: string) {
  stopBrowserHost()
  const root = join(dataDir, 'browser')
  const socket = new WebSocket('ws://127.0.0.1:' + port + browserHostPath, {
    headers: { Authorization: 'Bearer ' + token },
  })
  connection = socket
  const keys = new Map<string, string>()
  const send = (data: unknown) => {
    if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(data))
  }

  async function execute({ key, command }: Request) {
    if (command.kind === 'clear' || command.kind === 'create') {
      if (!inside(root, command.profile)) throw new Error('Invalid profile')
      if (command.kind === 'clear') return clear(command.profile)
      if (keys.has(key)) throw new Error('Duplicate tab')
      const profile = await partition(command.profile, command.port)
      if (connection !== socket) throw new Error('Closed')
      const guest = new Guest(profile, command.size, event => send({ event, key }))
      const id = String(guest.view.webContents.id)
      keys.set(key, id)
      guests.set(id, guest)
      return
    }
    const id = keys.get(key)
    const guest = id && guests.get(id)
    if (!id || !guest) throw new Error('Unknown tab')
    if (command.kind === 'destroy') {
      keys.delete(key)
      guests.delete(id)
      const profile = guest.view.webContents.session
      guest.destroy()
      profile.flushStorageData()
      await profile.cookies.flushStore()
      return
    }
    return guest.run(command)
  }

  socket.on('message', data => {
    try {
      const request = engineRequest.parse(JSON.parse(data.toString()))
      const { id } = request
      void execute(request).then(value => send({ id, value, error: false }),
        () => send({ id, error: true }))
    } catch {
      socket.terminate()
    }
  })
  socket.on('close', () => {
    if (connection === socket) {
      connection = undefined
      destroyAll()
    }
  })
  await new Promise<void>((resolve, reject) => {
    socket.once('open', resolve)
    socket.on('error', reject)
  })
}
