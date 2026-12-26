import { type BrowserCommand, type BrowserObservation, browserPath, type BrowserState, type ViewerInput } from '@cv/core/browser'
import { attachBrowser, browserRoutes } from '@cv/sidecar/browser/host'
import { app, BrowserWindow, screen, webContents } from 'electron'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer, type Server } from 'node:http'
import { WebSocket } from 'ws'
import { connectBrowserHost, positionBrowser } from '~/packages/desktop/src/browser/host'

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
  let selected = await state()
  const frames: Buffer[] = []
  ws.on('message', (bytes, binary) => {
    if (binary && Buffer.isBuffer(bytes)) frames.push(bytes)
    if (!binary) selected = JSON.parse(bytes.toString())
  })
  function send(input: ViewerInput) {
    const { selected: tabId, revision } = selected
    ws.send(JSON.stringify({ input, tabId, revision }))
  }
  async function until(ready: (state: BrowserState) => boolean) {
    const signal = AbortSignal.timeout(6000)
    while (!ready(selected)) await once(ws, 'message', { signal })
  }
  return {
    send,
    until,
    frames,
    get selected() {
      return selected
    },
  }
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
    await remote.until(() => remote.frames.some(data => data[0] === 137))
    const png = remote.frames.find(data => data[0] === 137)!
    assert.equal(png.readUInt32BE(16), 1280)
    assert.equal(png.readUInt32BE(20), 800)
    await form('Shared', 'button')
    assert((await agent({ action: 'screenshot' })).image)
    const guest = webContents.getAllWebContents().find(page =>
      page.getURL() === url + '/'
    )
    assert(guest)
    assert.equal(await guest.executeJavaScript('innerWidth'), 640)
    assert.equal(await guest.executeJavaScript('typeof require'), 'undefined')
    const density = screen.getDisplayMatching(win.getBounds()).scaleFactor
    assert.equal(await guest.executeJavaScript('devicePixelRatio'), density)
    assert.equal(local.frames.length, 0)
    await local.until(state => state.width === 640)
    const beforeResize = local.selected.revision
    assert(positionBrowser(win, { ...box, width: 571 }))
    await remote.until(state => state.width === 571)
    assert.equal(local.selected.revision, beforeResize)
    await form('Resized', 'button')
    assert.equal(await guest.executeJavaScript('innerWidth'), 571)
    assert.equal(await guest.executeJavaScript('devicePixelRatio'), density)
    local.send({ action: 'mirror', token: crypto.randomUUID(), enabled: true })
    await agent({ action: 'scroll' })
    assert.equal(local.frames.length, 0)
    local.send({ action: 'mirror', token, enabled: true })
    await local.until(() => local.frames.length > 0)
    positionBrowser(win, undefined)
    const previous = local.frames.length
    await form('Detached', 'button')
    await local.until(() => local.frames.length > previous)
    local.send({ action: 'mirror', token, enabled: false })
    assert(positionBrowser(win, { ...box, width: 571 }))
    const afterRestore = local.frames.length
    local.send({ action: 'mirror', token, enabled: true })
    await local.until(() => local.frames.length > afterRestore)
    local.send({ action: 'mirror', token, enabled: false })
    assert.equal(
      await guest.executeJavaScript('document.querySelector("button").textContent'),
      'Detached',
    )
    positionBrowser(win, undefined)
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
