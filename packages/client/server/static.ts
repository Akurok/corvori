import { contentType } from 'mime-types'
import { createHmac } from 'node:crypto'
import { createReadStream, readFileSync, statSync } from 'node:fs'
import { createServer } from 'node:http'
import { isIP } from 'node:net'
import { extname, resolve, sep } from 'node:path'
import { attachmentDownloadMiddleware } from './attachment-downloads'
import { attachBrowserProxy } from './browser'

const root = resolve('dist')

const {
  FRONTEND_HOST,
  FRONTEND_PORT,
  CORVORI_ENDPOINTS,
  CORVORI_PROOF,
  CORVORI_CONVEX_INTERNAL_URL,
} = process.env

const endpoints = JSON.parse(CORVORI_ENDPOINTS!)
const script = JSON.stringify(endpoints).replaceAll('<', '\\u003c')

const html = readFileSync(resolve(root, 'index.html'), 'utf8')
  .replace('<head>', () => `<head><script>window.corvoriEndpoints=${script}</script>`)

const downloads = attachmentDownloadMiddleware(CORVORI_CONVEX_INTERNAL_URL!)

const allowed = new Set([
  'localhost',
  new URL(endpoints.frontendUrl).hostname,
  ...(process.env.ALLOWED_HOSTS ?? '').split(','),
])

const server = createServer((req, res) => {
  const host = req.headers.host?.split(':')[0]
  if (!host || (!isIP(host) && !allowed.has(host))) {
    return res.writeHead(403).end()
  }

  const challenge = req.headers['x-corvori-challenge']
  if (
    typeof challenge === 'string' && challenge.length === 64
    && req.socket.remoteAddress === '127.0.0.1'
  ) {
    res.setHeader('X-Corvori-Proof',
      createHmac('sha256', CORVORI_PROOF!).update(challenge).digest('hex'))
  }

  downloads(req, res, () => {
    if (!['GET', 'HEAD'].includes(req.method!)) return res.writeHead(405).end()
    let file: string
    try {
      file = resolve(root,
        '.' + decodeURIComponent(new URL(req.url!, 'http://localhost').pathname))
    } catch {
      return res.writeHead(400).end()
    }
    if (
      file.startsWith(root + sep) && file !== resolve(root, 'index.html')
      && statSync(file, { throwIfNoEntry: false })?.isFile()
    ) {
      res.setHeader('Content-Type',
        contentType(extname(file)) || 'application/octet-stream')
      createReadStream(file).on('error', () => res.destroy()).pipe(res)
      return
    }
    res.writeHead(200, {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
    }).end(html)
  })
})
attachBrowserProxy(server)
server.listen(Number(FRONTEND_PORT), FRONTEND_HOST)
