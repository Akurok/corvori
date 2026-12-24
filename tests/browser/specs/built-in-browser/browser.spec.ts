import { type BrowserCommand, type BrowserObservation, browserPath } from '@cv/core/browser'
import { attachBrowser, browserRoutes } from '@cv/sidecar/browser/host'
import { expect, type Page, test } from '@playwright/test'
import { once } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer, get, type Server } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import sharp from 'sharp'
import { WebSocket, WebSocketServer } from 'ws'
import { attachBrowserProxy } from '~/packages/client/server/browser'

test.use({ deviceScaleFactor: 2 })
const previous = process.env.CHAT_DATA_DIR
let directory: string
test.beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'browser-test-'))
  process.env.CHAT_DATA_DIR = directory
})
test.afterEach(() => {
  if (previous === undefined) delete process.env.CHAT_DATA_DIR
  else process.env.CHAT_DATA_DIR = previous
  rmSync(directory, { recursive: true, force: true, maxRetries: 3 })
})

async function listen(server: Server, host = '127.0.0.1') {
  server.listen(0, host)
  await once(server, 'listening')
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('Missing port')
  return address.port
}

async function post<T>(path: string, body: object) {
  const response = await browserRoutes.request('/' + path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      sessionId: 'session',
      owner: path === 'ticket' ? true : 'turn',
      userId: path === 'invalidate' ? undefined : 'owner',
      agentId: 'agent',
      ...body,
    }),
  })
  expect(response.ok).toBe(true)
  return await response.json() as T
}

async function agent(input: BrowserCommand, sessionId = 'session', sites?: string[]) {
  const { id } = await post<{ id: string }>('agent', {
    sessionId,
    input,
    once: !sites,
    sites: sites ?? [],
  })
  return post<BrowserObservation>('result', { sessionId, key: id })
}

async function checkSidebarTabs(page: Page) {
  const panel = page.locator('[data-slot="sidebar-panel"]')
  const width = () => panel.evaluate(node => node.getBoundingClientRect().width)
  const divider = page.getByRole('separator', { name: 'Resize sidebar' })
  const session = page.getByRole('tab', { name: 'Session' })
  const browser = page.getByRole('tab', { name: /127\.0\.0\.1/ })

  await expect(session).toHaveAttribute('aria-selected', 'true')
  await expect(divider).toHaveCount(0)
  const fixedWidth = await width()
  await browser.click()
  await expect.poll(width).toBe(520)
  await divider.press('ArrowLeft')
  await expect.poll(width).toBe(552)

  await session.click()
  await expect(page.getByText('Session settings')).toBeVisible()
  await expect(divider).toHaveCount(0)
  await expect.poll(width).toBe(fixedWidth)
  await browser.click()
  await expect.poll(width).toBe(552)
}

async function checkViewportAnchor(page: Page) {
  const menu = page.getByRole('listbox')
  const result = await menu.evaluate(async popup => {
    const chat = document.querySelector('main')!
    const trigger = document.querySelector('[aria-label="Browser viewport"]')!
    const gap = () =>
      popup.getBoundingClientRect().top - trigger.getBoundingClientRect().bottom
    const shifts = []
    const start = scrollY
    for (let i = 1; i <= 5; i++) {
      await new Promise(requestAnimationFrame)
      chat.style.minHeight = innerHeight + i * 50 + 'px'
      const before = gap()
      window.scrollTo({ top: document.body.scrollHeight, behavior: 'instant' })
      shifts.push(Math.abs(gap() - before))
    }
    const distance = scrollY - start
    chat.style.removeProperty('min-height')
    window.scrollTo({ top: start, behavior: 'instant' })
    return { distance, shifts }
  })
  expect(result.distance).toBeGreaterThan(0)
  expect(Math.max(...result.shifts)).toBeLessThan(1)
}

async function checkNavigationFailure(page: Page, url: string) {
  const server = createServer((_req, res) => res.end('Recovery succeeded'))
  const port = await listen(server)
  await new Promise<void>(resolve => server.close(() => resolve()))
  const local = 'http://localhost:' + port
  const target = 'http://127.0.0.1:' + port + '/preview'
  const input = { action: 'navigate' as const, url: target }
  const failure = await agent(input, 'session', [local])
  expect(failure.text).toContain('Connection refused')
  const alert = page.getByRole('alert')
  await expect(alert).toHaveText(failure.text)
  await expect(page.getByLabel('Browser address')).toHaveValue(target)
  await expect(page.getByRole('img', { name: 'Live browser page' })).toBeHidden()

  server.listen(port, '127.0.0.1')
  await once(server, 'listening')
  try {
    await page.getByLabel('reload').click()
    await expect(alert).toHaveCount(0)
    const result = await agent({ action: 'inspect' }, 'session', [local])
    expect(result.text).toContain('Recovery succeeded')
    const restricted = await agent({ action: 'navigate', url: 'http://localhost:3210' })
    expect(restricted.text).toContain('restricted')
    await expect(alert).toHaveText(restricted.text)
    await agent({ action: 'navigate', url })
    await expect(alert).toHaveCount(0)
  } finally {
    server.close()
  }
}

test('live sidebar and agent share the same page', async ({ page, baseURL }) => {
  const host = createServer()
  const stop = attachBrowser(host)
  const frontend = createServer((req, res) => {
    if (req.url === '/ticket') {
      void post('ticket', { admin: true, access: 'control', userId: 'owner' }).then(
        ticket => res.end(JSON.stringify(ticket)),
      )
      return
    }
    get(baseURL + req.url!, response => {
      res.writeHead(response.statusCode!, response.headers)
      response.pipe(res)
    })
  })
  const app = createServer((req, res) => {
    res.setHeader('content-type', 'text/html')
    if (req.url === '/status') return res.end(req.headers.cookie ? 'signed in' : 'guest')
    res.setHeader('set-cookie', 'fixture=yes; HttpOnly; Path=/')
    res.end(`<body style="display:grid;place-items:center;margin:0">
     <button style="width:60vw;height:50vh" onclick="this.textContent=Number(this.textContent)+1;console.error('test error')">0</button>
     </body>`)
  })
  try {
    attachBrowserProxy(frontend, String(await listen(host)))
    const root = 'http://127.0.0.1:' + await listen(frontend)
    const url = 'http://127.0.0.1:' + await listen(app)
    const snapshot = JSON.parse((await agent({ action: 'navigate', url })).text).snapshot
    const selector = snapshot.match(/button .*?\[ref=([^\]]+)\]/)?.[1]
    expect(selector).toBeTruthy()
    await agent({ action: 'click', selector })
    await page.goto(root + '/?fixture=built-in-browser')
    await checkSidebarTabs(page)
    const frame = page.getByRole('img', { name: 'Live browser page' })
    await expect.poll(() => frame.evaluate((img: HTMLImageElement) => img.naturalWidth))
      .toBeGreaterThan(0)
    const ticket = await post('ticket', {
      admin: false,
      access: 'view',
      userId: 'viewer',
    })
    const connect = () =>
      new WebSocket(root.replace('http:', 'ws:') + browserPath, { origin: root })
    const spectator = connect()
    await once(spectator, 'open')
    spectator.send(JSON.stringify(ticket))
    const { tabs } = JSON.parse((await once(spectator, 'message'))[0].toString())
    const tabId = tabs[0].id
    spectator.send(JSON.stringify({ input: { action: 'select', tabId } }))
    const { revision } = JSON.parse((await once(spectator, 'message'))[0].toString())
    spectator.send(
      JSON.stringify({ input: { action: 'click', x: 640, y: 400 }, tabId, revision }),
    )
    const replay = connect()
    await once(replay, 'open')
    replay.send(JSON.stringify(ticket))
    const [event] = await Promise.race([once(replay, 'close'), once(replay, 'message')])
    expect(typeof event).toBe('number')
    await post('invalidate', { userId: 'viewer' })
    await expect.poll(() => spectator.readyState).toBe(WebSocket.CLOSED)
    const viewport = page.getByRole('combobox', { name: 'Browser viewport' })
    await viewport.click()
    await checkViewportAnchor(page)
    await page.getByRole('option', { name: 'Desktop' }).click()
    await expect(viewport).toHaveText('Desktop')
    await expect.poll(() => frame.evaluate((img: HTMLImageElement) => img.naturalWidth))
      .toBeGreaterThan(0)
    await viewport.click()
    await page.getByRole('option', { name: 'Follow sidebar' }).click()
    await expect(viewport).toHaveText('Follow sidebar')
    await expect(page.getByText('1280 × 800')).toBeHidden()
    await page.getByRole('tab', { name: 'Session' }).click()
    await page.getByRole('tab', { name: /127\.0\.0\.1/ }).click()
    await expect(viewport).toHaveText('Follow sidebar')
    await viewport.click()
    await page.getByRole('option', { name: 'Mobile' }).click()
    await expect(viewport).toHaveText('Mobile')
    const divider = page.getByRole('separator', { name: 'Resize sidebar' })
    await divider.press('ArrowLeft')
    const box = (await divider.boundingBox())!
    await page.mouse.move(box.x + 2, box.y + 80)
    await page.mouse.down()
    await page.mouse.move(box.x + 70, box.y + 80)
    await page.mouse.up()
    const imageSize = () =>
      frame.evaluate((img: HTMLImageElement) => [img.naturalWidth, img.naturalHeight])
    await expect.poll(imageSize).toEqual([780, 1688])
    await frame.click()
    await expect.poll(async () =>
      JSON.parse((await agent({ action: 'inspect', selector: 'button' })).text).text
    ).toBe('2')
    await agent({ action: 'inspect' })
    expect((await agent({ action: 'click', selector })).text).toContain('Stale')
    const result = await agent({ action: 'inspect', selector: 'button' })
    expect(JSON.parse(result.text).text).toBe('2')
    expect((await agent({ action: 'errors' })).text).toContain('test error')
    expect((await agent({ action: 'screenshot' })).image?.length).toBeGreaterThan(100)
    await page.getByRole('button', { name: 'New tab' }).click()
    const address = page.getByRole('tabpanel', { name: 'New tab' }).getByLabel(
      'New tab address',
    )
    await address.fill(url + '/status')
    await address.press('Enter')
    await expect(page.getByRole('tab', { name: /127/ })).toHaveCount(2)
    expect(JSON.parse((await agent({ action: 'inspect', selector: 'button' })).text).text)
      .toBe('2')
    await page.getByRole('button', { name: /Close 127/ }).last().click()
    await expect(page.getByRole('tab', { name: /127/ })).toHaveCount(1)
    const link = page.getByRole('link', { name: 'Test link' })
    await link.evaluate((a, url) => a.setAttribute('href', url), url + '/status')
    await link.click()
    await expect(page.getByLabel('Browser address', { exact: true })).toHaveValue(
      url + '/status',
    )
    await page.getByRole('button', { name: /Close 127/ }).last().click()
    await expect(page.getByRole('tab', { name: /127/ })).toHaveCount(1)
    await post('invalidate', { userId: 'owner' })
    await page.getByText('Reconnect browser').click()
    await page.getByRole('tab', { name: /127/ }).click()
    const { id } = await post<{ id: string }>('agent', {
      sessionId: 'other',
      input: { action: 'inspect' },
      once: false,
      sites: [],
    })
    expect(await post('result', { key: id })).toBeNull()
    expect(await post('result', { key: id, sessionId: 'other', agentId: 'other' }))
      .toBeNull()
    expect(await post('result', { key: id, sessionId: 'other', owner: 'other' }))
      .toBeNull()
    expect(await post('result', { key: id, sessionId: 'other' })).toEqual({
      text: 'Open a site using navigate first.',
    })
    const status = { action: 'navigate' as const, url: url + '/status' }
    expect((await agent(status)).text).toContain('signed in')
    expect((await agent(status, 'other')).text).toContain('guest')
    await checkNavigationFailure(page, url)
    await post('clear', {})
    await expect(page.getByRole('tab', { name: 'Session' })).toHaveAttribute(
      'aria-selected',
      'true',
    )
    await expect(page.getByRole('tab')).toHaveCount(1)
    expect((await agent(status)).text).toContain('guest')
  } finally {
    await page.close()
    await stop()
    for (const server of [frontend, host, app]) server.close()
  }
})

test('only session approvals follow redirects across loopback aliases', async () => {
  const app = createServer((req, res) => {
    if (req.url === '/redirect') {
      res.writeHead(302, { location: alias + '/ready' }).end()
    } else res.end('Local app')
  })
  const port = await listen(app)
  const local = 'http://localhost:' + port
  const alias = 'http://127.0.0.1:' + port
  const input = { action: 'navigate' as const, url: local + '/redirect' }
  try {
    expect((await agent(input)).text).toContain('Navigation blocked')
    const result = await agent(input, 'session', [local])
    expect(JSON.parse(result.text)).toMatchObject({
      url: alias + '/ready',
      text: 'Local app',
    })
    expect((await agent({ action: 'inspect' }, 'session', [])).text)
      .toContain('request access')
  } finally {
    await post('invalidate', {})
    app.close()
  }
})

test('dev server can reload live while unrelated local services stay blocked', async () => {
  let hits = 0
  const other = createServer((_req, res) => {
    hits++
    res.end('private')
  })
  const otherUrl = 'http://127.0.0.1:' + await listen(other)
  const app = createServer((req, res) => {
    if (req.url === '/redirect') return res.writeHead(302, { location: otherUrl }).end()
    res.setHeader('content-type', 'text/html')
    res.end(`<body>
      <a href="${otherUrl}">Other</a>
      <script>
      const socket=new WebSocket('ws://'+location.host)
      socket.onmessage=()=>document.body.dataset.live='connected'
      fetch('${otherUrl}',{mode:'no-cors'}).finally(()=>document.body.dataset.done='yes')
      </script>
    </body>`)
  })
  const sockets = new WebSocketServer({ server: app })
  sockets.on('connection', client => client.send('ready'))
  try {
    const url = 'http://localhost:' + await listen(app, 'localhost')
    await agent({ action: 'navigate', url })
    await expect.poll(async () =>
      (await agent({ action: 'inspect', selector: 'body' })).text
    ).toContain('connected')
    expect((await agent({ action: 'inspect', selector: 'body' })).text).toContain(
      'data-done',
    )
    const result = await agent({ action: 'click', selector: 'a' })
    expect(result.text).toContain('Navigation blocked')
    const redirect = await agent({ action: 'navigate', url: url + '/redirect' })
    expect(redirect.text).toContain('Navigation blocked')
    expect(hits).toBe(0)
  } finally {
    await post('invalidate', {})
    sockets.close()
    other.close()
    app.close()
  }
})

async function watch(endpoint: string, highDensity: boolean) {
  const ticket = await post<{ ticket: string }>('ticket', {
    admin: false,
    access: 'view',
  })
  const frames: Buffer[] = []
  const socket = new WebSocket(endpoint)
  socket.on('message', (data, binary) => {
    if (binary && Buffer.isBuffer(data)) frames.push(data)
  })
  await once(socket, 'open')
  socket.send(JSON.stringify({ ...ticket, highDensity }))
  const { tabs } = JSON.parse((await once(socket, 'message'))[0].toString())
  socket.send(JSON.stringify({ input: { action: 'select', tabId: tabs[0].id } }))
  return frames
}

test('idle PNG follows the shared viewport and yields to live JPEGs on scroll', async () => {
  const host = createServer()
  const stop = attachBrowser(host)
  const app = createServer((_req, res) => {
    res.setHeader('content-type', 'text/html')
    res.end(`<body style="margin:0">
      <div style="background:red;height:100vh"></div>
      <div style="background:blue;height:100vh"></div>
    </body>`)
  })
  try {
    const url = 'http://127.0.0.1:' + await listen(app)
    await agent({ action: 'navigate', url })
    const endpoint = 'ws://127.0.0.1:' + await listen(host) + browserPath
    const frames = await watch(endpoint, false)
    const last = () => frames.at(-1)!
    const image = async () => last() && await sharp(last()).metadata()
    await expect.poll(image).toMatchObject({ format: 'png' })
    const { width, height } = await image()
    await watch(endpoint, true)
    const retina = { format: 'png', width: width * 2, height: height * 2 }
    await expect.poll(image).toMatchObject(retina)
    frames.length = 0
    await agent({ action: 'scroll', delta: height })
    await expect.poll(() => frames.length).toBeGreaterThan(0)
    expect((await sharp(frames[0]).metadata()).format).toBe('jpeg')
    await expect.poll(image).toMatchObject(retina)
    const pixel = await sharp(last()).extract({ left: 0, top: 0, width: 1, height: 1 })
      .removeAlpha().raw().toBuffer()
    expect([...pixel]).toEqual([0, 0, 255])
  } finally {
    await stop()
    host.close()
    app.close()
  }
})

test('saved tabs are lazy, ordered and scoped to one conversation', async () => {
  let visits = 0
  const app = createServer((req, res) => {
    if (req.url === '/favicon.ico') return res.writeHead(204).end()
    visits++
    if (req.url === '/login') {
      res.setHeader('set-cookie', 'fixture=yes; Max-Age=3600; HttpOnly; Path=/')
    }
    res.end(req.headers.cookie ? 'signed in' : 'guest')
  })
  const url = 'http://127.0.0.1:' + await listen(app)
  const sites = [url.replace('127.0.0.1', 'localhost')]
  const list = async () => JSON.parse((await agent({ action: 'list' })).text)
  try {
    const open = async (path: string) =>
      JSON.parse((await agent({ action: 'open', url: url + path })).text)
    const first = await open('/login')
    const second = await open('/account')
    expect(second.text).toBe('signed in')
    await agent({ action: 'select', tabId: first.tabId })
    const request = {
      input: { action: 'navigate', url: url + '/other' },
      toolCallId: 'call',
    }
    await post('prepare', request)
    await agent({ action: 'navigate', url: url + '/changed' })
    const result = await post<{ id: string }>('agent', {
      ...request,
      once: true,
      sites: [],
    })
    const stale = await post<BrowserObservation>('result', { key: result.id })
    expect(stale.text).toContain('Tab changed')
    await post('revoke-site', { site: sites[0] })
    expect((await agent({ action: 'inspect' })).text).toContain('request access')
    expect((await list())[0]).toMatchObject({ id: first.tabId, selected: true })
    await post('invalidate', {})
    const before = visits
    expect(await list()).toEqual(
      [first, second].map(tab => ({ id: tab.tabId, origin: url, selected: false })),
    )
    const inspect = { action: 'inspect' as const, tabId: second.tabId }
    expect((await agent(inspect)).text).toContain('request access')
    expect(visits).toBe(before)
    expect((await agent(inspect, 'session', sites)).text).toContain('signed in')
    expect(visits).toBe(before + 1)
    await agent({ action: 'close', tabId: second.tabId }, 'session', sites)
    expect(await list()).toHaveLength(1)
    await post('invalidate', {})
    await post('clear', {})
    expect(await list()).toEqual([])
    expect((await open('/account')).text).toBe('guest')
  } finally {
    await post('invalidate', {})
    app.close()
  }
})
