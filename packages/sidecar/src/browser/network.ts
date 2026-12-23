import { localTarget } from '@cv/core/browser'
import ipaddr from 'ipaddr.js'
import { lookup } from 'node:dns/promises'
import { createServer, type OutgoingHttpHeaders, request } from 'node:http'
import { connect, type LookupFunction, type Socket } from 'node:net'
import type { Duplex } from 'node:stream'

import { BlockedAddress } from './navigation'

type ReportFailure = (url: URL, error: unknown) => void

function protectedPorts() {
  const configured = process.env.CORVORI_BROWSER_BLOCKED_PORTS?.split(',')
  return new Set([
    3210,
    3211,
    4210,
    4211,
    6791,
    Number(process.env.MCP_PORT ?? 3212),
    ...(configured ?? []).map(Number),
  ])
}

function portOf(url: URL) {
  return Number(url.port || (url.protocol === 'https:' ? 443 : 80))
}

export function checkAddress(address: string, local: boolean, port: number) {
  const range = ipaddr.process(address).range()
  if (range === 'unicast' && !local) return
  if (local && range === 'loopback' && port >= 1024 && !protectedPorts().has(port)) return
  throw new BlockedAddress('This address is reserved or private.')
}

/** Dev servers may bind either loopback address. Keep both pinned. */
const loopbackLookup: LookupFunction = (_host, options, done) => {
  const addresses = [{ address: '127.0.0.1', family: 4 }, { address: '::1', family: 6 }]
  if (options.all) done(null, addresses)
  else done(null, addresses[0].address, 4)
}

/** Resolve once and connect to the checked address, including HTTPS and hot reload. */
async function target(url: URL, allowed: () => URL | undefined) {
  const port = portOf(url)
  const current = allowed()
  const local = !!current && localTarget(current) && localTarget(url)
    && portOf(current) === port
  const host = url.hostname.replace(/^\[|\]$/g, '')
  if (host === 'localhost') {
    checkAddress('127.0.0.1', local, port)
    return { host, port, lookup: loopbackLookup, autoSelectFamily: true }
  }
  const { address } = await lookup(host)
  checkAddress(address, local, port)
  return { host: address, port }
}

async function tunnel(
  url: URL,
  report: ReportFailure,
  socket: Duplex,
  head: Buffer,
  allowed: () => URL | undefined,
) {
  const upstream = connect(await target(url, allowed), () => {
    socket.write('HTTP/1.1 200 Connection Established\r\n\r\n')
    if (head.length) upstream.write(head)
    socket.pipe(upstream).pipe(socket)
  })
  socket.on('close', () => upstream.destroy())
  upstream.on('error', error => {
    report(url, error)
    socket.destroy()
  })
}

/** Chromium uses a separate loopback proxy for each isolated session. */
export async function browserProxy(
  allowed: () => URL | undefined,
  report: ReportFailure,
) {
  const sockets = new Set<Socket>()
  const server = createServer((req, res) => {
    const url = URL.parse(req.url ?? '')
    if (!url || url.protocol !== 'http:') return res.writeHead(403).end()
    const fail = (error: unknown) => {
      report(url, error)
      res.destroy()
    }
    void target(url, allowed).then(destination => {
      const headers: OutgoingHttpHeaders = {
        ...req.headers,
        host: url.host,
      }
      delete headers['proxy-authorization']
      delete headers['proxy-connection']
      const outgoing = request({
        ...destination,
        method: req.method,
        path: url.pathname + url.search,
        headers,
        agent: false,
      }, incoming => {
        res.writeHead(incoming.statusCode ?? 502, incoming.headers)
        incoming.pipe(res)
      })
      outgoing.on('error', fail)
      res.on('close', () => outgoing.destroy())
      req.pipe(outgoing)
    }).catch(fail)
  })
  server.on('connection', socket => {
    sockets.add(socket)
    socket.on('error', () => socket.destroy())
    socket.once('close', () => sockets.delete(socket))
  })
  server.on('connect', (req, socket, head) => {
    const url = URL.parse('https://' + req.url)
    if (!url) return socket.destroy()
    void tunnel(url, report, socket, head, allowed).catch(error => {
      report(url, error)
      socket.destroy()
    })
  })
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  const address = server.address()
  if (!address || typeof address === 'string') {
    throw new Error('Browser proxy unavailable')
  }
  return {
    port: address.port,
    close() {
      server.close()
      for (const socket of sockets) socket.destroy()
    },
  }
}
