import { browserColorScheme, type BrowserGrant, browserPath, browserToolSchema, viewerInput } from '@cv/core/browser'
import { Hono } from 'hono'
import { randomUUID } from 'node:crypto'
import type { Server } from 'node:http'
import { type WebSocket, WebSocketServer } from 'ws'
import { z } from 'zod'
import { acceptDesktop, desktopEnabled, desktopRunner, stopDesktop } from './native'
import { cancelBrowserInstall } from './page'
import { BrowserSession } from './session'
import { profileRoot, purgeStorage } from './storage'
import type { Viewer } from './stream'

const sessionId = z.string().min(1)

const grant = z.object({
  sessionId,
  userId: z.string(),
  admin: z.boolean(),
  sites: z.array(z.string()).optional(),
  access: z.enum(['view', 'control']),
})

const agent = z.object({
  sessionId,
  owner: z.string(),
  userId: z.string(),
  agentId: z.string(),
  toolCallId: z.string().optional(),
  sites: z.array(z.string()),
  once: z.boolean(),
  input: browserToolSchema,
})

const sessions = new Map<string, BrowserSession>()
const tickets = new Map<string, BrowserGrant>()
const connections = new Set<Viewer>()

function getSession(id: string) {
  if (clearing.has(id)) throw new Error('Clearing browser')
  let session = sessions.get(id)
  if (!session) sessions.set(id, session = new BrowserSession(id))
  return session
}

const clearing = new Set<string>()

export async function clearBrowser(sessionId: string, reset = false) {
  if (clearing.has(sessionId)) throw new Error('Already clearing browser')
  clearing.add(sessionId)
  try {
    for (const [ticket, g] of tickets) {
      if (g.sessionId === sessionId) tickets.delete(ticket)
    }
    const session = sessions.get(sessionId)
    sessions.delete(sessionId)
    await session?.shutdown(reset)
    if (desktopEnabled) {
      await desktopRunner(randomUUID())({
        kind: 'clear',
        profile: profileRoot(sessionId),
      })
    }
    await purgeStorage(sessionId)
    if (reset && session) {
      const replacement = new BrowserSession(sessionId)
      sessions.set(sessionId, replacement)
      for (const viewer of connections) {
        if (viewer.sessionId !== sessionId || viewer.socket.readyState !== 1) continue
        viewer.selected = undefined
        replacement.attach(viewer)
      }
    }
  } catch (error) {
    for (const viewer of connections) {
      if (viewer.sessionId === sessionId) viewer.socket.terminate()
    }
    throw error
  } finally {
    clearing.delete(sessionId)
  }
}
export const browserRoutes = new Hono()
  .post('/clear', async c => {
    const args = z.object({ sessionId }).parse(await c.req.json())
    await clearBrowser(args.sessionId, true)
    return c.json(null)
  })
  .post('/ticket', async c => {
    const ticket = randomUUID()
    tickets.set(ticket, grant.parse(await c.req.json()))
    setTimeout(() => tickets.delete(ticket), 15000).unref()
    return c.json({ ticket })
  })
  .post('/revoke-site', async c => {
    const { sessionId: id, site } = z.object({ sessionId, site: z.string() }).parse(
      await c.req.json(),
    )
    for (const [key, grant] of tickets) if (grant.sessionId === id) tickets.delete(key)
    await sessions.get(id)?.revokeSite(site)
    return c.json(null)
  })
  .post('/invalidate', async c => {
    const args = z.object({ sessionId, userId: z.string().optional() }).parse(
      await c.req.json(),
    )
    const matches = (g: BrowserGrant) =>
      g.sessionId === args.sessionId && (!args.userId || g.userId === args.userId)
    for (const [id, g] of tickets) if (matches(g)) tickets.delete(id)
    for (const viewer of connections) if (matches(viewer)) viewer.socket.terminate()
    if (args.userId) {
      sessions.get(args.sessionId)?.revoke(args.userId)
    } else {
      const session = sessions.get(args.sessionId)
      sessions.delete(args.sessionId)
      await session?.shutdown()
    }
    return c.json(null)
  })
  .post('/prepare', async c => {
    const args = agent.omit({ sites: true, once: true }).parse(await c.req.json())
    getSession(args.sessionId).prepare(args)
    return c.json(null)
  })
  .post('/agent', async c => {
    const args = agent.parse(await c.req.json())
    const result = await getSession(args.sessionId).agent(args, c.req.raw.signal)
    return c.json(result)
  })
  .post('/result', async c => {
    const args = z.object({
      agentId: z.string(),
      sessionId,
      owner: z.string(),
      key: z.string(),
    }).parse(await c.req.json())
    return c.json(sessions.get(args.sessionId)?.read(args) ?? null)
  })

function consume(ticket: string) {
  const grant = tickets.get(ticket)
  tickets.delete(ticket)
  return grant
}

function accept(socket: WebSocket) {
  let viewer: Viewer | undefined
  let lease = setTimeout(() => socket.terminate(), 10000)
  socket.on('error', () => socket.terminate())
  socket.on('close', () => {
    clearTimeout(lease)
    if (!viewer) return
    connections.delete(viewer)
    const session = sessions.get(viewer.sessionId)
    session?.detach(viewer)
  })
  socket.on('message', data => {
    let message
    try {
      message = JSON.parse(data.toString())
    } catch {
      return socket.terminate()
    }

    if (typeof message?.ticket === 'string') {
      const auth = consume(message.ticket)
      if (!auth || (viewer && !sameIdentity(viewer, auth))) {
        return socket.terminate()
      }

      clearTimeout(lease)
      lease = setTimeout(() => socket.terminate(), 60000)
      const highDensity = message.highDensity === true
      const parsedScheme = browserColorScheme.safeParse(message.colorScheme)
      const colorScheme = parsedScheme.success ? parsedScheme.data : undefined

      if (viewer) {
        viewer.sites = auth.sites
        const session = sessions.get(viewer.sessionId)
        if (auth.access === 'control' && colorScheme) session?.setColorScheme(colorScheme)
        if (viewer.highDensity === highDensity) return
        viewer.highDensity = highDensity
        return session?.refreshDisplay(viewer)
      }

      const native =
        desktopEnabled && message.native === true && auth.access === 'control'
          ? randomUUID()
          : undefined
      viewer = { ...auth, socket, highDensity, native }
      connections.add(viewer)

      try {
        const session = getSession(auth.sessionId)
        if (auth.access === 'control' && colorScheme) session.setColorScheme(colorScheme)
        return session.attach(viewer)
      } catch {
        return socket.terminate()
      }
    }

    const input = viewerInput.safeParse(message?.input)
    if (!viewer || !input.success) return socket.terminate()

    void sessions.get(
      viewer.sessionId,
    )?.input(
      viewer,
      input.data,
      message.tabId,
      message.revision,
    )
  })
}

function sameIdentity(a: BrowserGrant, b: BrowserGrant) {
  return a.userId === b.userId && a.sessionId === b.sessionId
    && a.access === b.access && a.admin === b.admin
}

export function attachBrowser(server: Server) {
  const wss = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 })
  const desktop = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 * 1024 })

  server.on('upgrade', (req, socket, head) => {
    if (acceptDesktop(desktop, req, socket, head)) return
    if (req.url !== browserPath) return socket.destroy()
    wss.handleUpgrade(req, socket, head, accept)
  })

  return async () => {
    cancelBrowserInstall()
    for (const client of wss.clients) client.terminate()
    wss.close()
    await Promise.allSettled([...sessions.values()].map(s => s.shutdown()))
    sessions.clear()
    tickets.clear()
    stopDesktop()
    desktop.close()
  }
}
