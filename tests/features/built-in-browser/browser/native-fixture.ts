import { type BrowserCommand, type BrowserObservation, browserPath, type BrowserState } from '@cv/core/browser'
import { attachBrowser, browserRoutes } from '@cv/sidecar/browser/host'
import { app, BrowserWindow, webContents } from 'electron'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer, type Server } from 'node:http'
import { WebSocket } from 'ws'
import { captureBrowser, connectBrowserHost, positionBrowser } from '~/packages/desktop/src/browser/host'

async function listen(server: Server) {
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  assert(address && typeof address !== 'string')
  return address.port
}

async function post<T>(path: string, fields: object) {
  const response = await browserRoutes.request('/' + path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      sessionId: 'session',
      userId: 'owner',
      agentId: 'agent',
      ...fields,
    }),
  })
  assert(response.ok)
  return await response.json() as T
}

async function agent(input: BrowserCommand) {
  const owner = 'turn'
  const { id } = await post<{ id: string }>('agent', {
    owner,
    input,
    sites: [],
    once: input.action === 'open',
  })
  return post<BrowserObservation>('result', { owner, key: id })
}

async function watch(port: number, access: 'control' | 'view') {
  const grant = await post<{ ticket: string }>('ticket', {
    admin: access === 'control',
    access,
  })
  const ws = new WebSocket('ws://127.0.0.1:' + port + browserPath)
  await once(ws, 'open')
  ws.send(JSON.stringify({ ...grant, native: true, highDensity: true }))
  const state = async () =>
    JSON.parse((await once(ws, 'message'))[0].toString()) as BrowserState
  const { tabs } = await state()
  ws.send(JSON.stringify({ input: { action: 'select', tabId: tabs[0].id } }))
  const selected = await state()
  const frames: Buffer[] = []
  ws.on('message', (bytes, binary) => {
    if (binary && Buffer.isBuffer(bytes)) frames.push(bytes)
  })
  return { ws, selected, frames }
}

async function form(text: string, selector: string) {
  await agent({ action: 'type', selector: 'input', text })
  await agent({ action: 'click', selector })
  const result = await agent({ action: 'inspect', selector: 'button' })
  assert.equal(JSON.parse(result.text).text, text)
}

async function run() {
  app.dock?.hide()
  const win = new BrowserWindow({ width: 850, height: 610, show: false })
  const host = createServer()
  const stop = attachBrowser(host)
  try {
    const port = await listen(host)
    await connectBrowserHost(port, process.argv[2], app.getPath('userData'))
    const url = process.argv[3]
    if (process.argv[4] === 'restore') {
      const tabs = JSON.parse((await agent({ action: 'list' })).text)
      assert.equal(tabs.length, 1)
      assert.equal(tabs[0].origin, url)
      assert(!tabs[0].url)
      const status = { action: 'open' as const, url: url + '/status' }
      assert.equal(JSON.parse((await agent(status)).text).text, 'signed in')
      await post('clear', {})
      assert.deepEqual(JSON.parse((await agent({ action: 'list' })).text), [])
      assert.equal(JSON.parse((await agent(status)).text).text, 'guest')
      return
    }
    const opened = await agent({ action: 'open', url })
    const ref = JSON.parse(opened.text).snapshot.match(/button .*?\[ref=([^\]]+)\]/)?.[1]
    assert(ref)
    await form('Background', ref)
    const local = await watch(port, 'control')
    const token = local.selected.native
    assert(token)
    const box = { token, x: 0, y: 0, width: 640, height: 400 }
    assert(!positionBrowser(win, { ...box, token: crypto.randomUUID() }))
    const deadline = Date.now() + 3000
    while (!positionBrowser(win, box)) {
      assert(Date.now() < deadline, 'Missing native view grant')
      await new Promise(resolve => setImmediate(resolve))
    }
    const remote = await watch(port, 'view')
    assert(!remote.selected.native)
    const timeout = AbortSignal.timeout(6000)
    while (!remote.frames.some(data => data[0] === 137)) {
      await once(remote.ws, 'message', { signal: timeout })
    }
    const png = remote.frames.find(data => data[0] === 137)!
    assert.equal(png.readUInt32BE(16), 2560)
    assert.equal(png.readUInt32BE(20), 1600)
    await form('Shared', 'button')
    assert((await agent({ action: 'screenshot' })).image)
    const guest = webContents.getAllWebContents().find(page =>
      page.getURL() === url + '/'
    )
    assert(guest)
    assert.equal(await guest.executeJavaScript('innerWidth'), 1280)
    assert.equal(await guest.executeJavaScript('typeof require'), 'undefined')
    await agent({ action: 'scroll' })
    assert(remote.frames.length > 0)
    assert.equal(local.frames.length, 0)
    assert.equal(await captureBrowser(win, crypto.randomUUID()), undefined)
    const snapshot = await captureBrowser(win, token)
    assert(snapshot && snapshot.bytes.byteLength > 8)
    assert.equal(snapshot.bytes[0], 137)
    assert.deepEqual(snapshot.bounds, { x: 0, y: 0, width: 640, height: 400 })
    positionBrowser(win, undefined)
    assert.equal(await captureBrowser(win, token), undefined)
    await form('Detached', 'button')
    await guest.executeJavaScript("document.querySelector('a').click()")
    const result = await agent({ action: 'inspect' })
    assert.match(result.text, /Navigation blocked/)
    const destroyed = once(guest, 'destroyed')
    guest.debugger.detach()
    await destroyed
  } finally {
    await stop()
    host.close()
  }
}

app.setPath('userData', process.env.CHAT_DATA_DIR!)
setTimeout(() => app.exit(2), 35000).unref()
void app.whenReady().then(run).then(() => app.exit(), error => {
  console.error(error)
  app.exit(1)
})
