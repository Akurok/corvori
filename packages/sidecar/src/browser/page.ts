import { type BrowserColorScheme, type BrowserCommand, type BrowserObservation, browserUrl, type PageInput } from '@cv/core/browser'
import { type Emit, NavigationPolicy, type Run } from '@cv/core/browser-engine'
import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { promisify } from 'node:util'
import type { CDPSession, Locator, Page } from 'playwright'
import type { Navigation } from './navigation'

let installing: Promise<unknown> | undefined
let installation: AbortController | undefined

export function cancelBrowserInstall() {
  installation?.abort()
}

export async function installBrowser() {
  if (installing) return installing
  installation = new AbortController()
  const path = createRequire(import.meta.url).resolve('playwright/package.json')
  installing = promisify(execFile)(process.execPath, [
    join(dirname(path), 'cli.js'),
    'install',
    'chromium',
    '--only-shell',
  ], { timeout: 180_000, signal: installation.signal }).finally(() => {
    installation = undefined
    installing = undefined
  })
  await installing
}

function captureErrors(page: Page) {
  const errors: string[] = []
  const record = (message: string) => {
    errors.push(message.slice(0, 2000))
    if (errors.length > 30) errors.shift()
  }
  page.on('console', message => {
    if (message.type() === 'error') record(message.text())
  })
  page.on('pageerror', error => record(error.message))
  return errors
}

export async function viewerAction(page: Page, input: PageInput) {
  switch (input.action) {
    case 'click':
      return page.mouse.click(input.x, input.y)
    case 'scroll':
      await page.mouse.move(input.x, input.y)
      return page.mouse.wheel(input.dx, input.dy)
    case 'type':
      return page.keyboard.insertText(input.text)
    case 'press':
      return page.keyboard.press(input.text)
    case 'reload':
      return page.reload({ waitUntil: 'domcontentloaded' })
    case 'back':
      return page.goBack({ waitUntil: 'domcontentloaded' })
    case 'forward':
      return page.goForward({ waitUntil: 'domcontentloaded' })
  }
}

function locate(live: LivePage, selector: string) {
  if (!selector.startsWith('@')) return live.page.locator('css=' + selector)
  const ref = /^@([a-f0-9]+):((?:f\d+)?e\d+)$/.exec(selector)
  if (ref && live.snapshotId === ref[1]) return live.page.locator('aria-ref=' + ref[2])
}

async function inspect(live: LivePage, signal: AbortSignal) {
  const snapshotId = randomUUID().slice(0, 8)
  const snapshot = await live.page.ariaSnapshot({ mode: 'ai', signal })
  live.snapshotId = snapshotId
  const body = live.page.locator('body')
  return {
    snapshot: snapshot.slice(0, 12000).replace(/\[ref=((?:f\d+)?e\d+)\]/g,
      '[ref=@' + snapshotId + ':$1]'),
    text: (await body.innerText({ signal })).slice(0, 8000),
  }
}

async function attributes(element: Locator) {
  return element.evaluate(el => ({
    tag: el.tagName,
    text: el.textContent?.slice(0, 4000),
    attributes: Array.from(el.attributes).filter(a => a.name !== 'value').slice(0, 30)
      .map(a => [a.name, a.value.slice(0, 256)]),
    bounds: el.getBoundingClientRect().toJSON(),
    display: getComputedStyle(el).display,
  }))
}

export async function agentAction(
  live: LivePage,
  input: BrowserCommand,
  signal: AbortSignal,
): Promise<BrowserObservation> {
  const { page, errors } = live
  const { action, selector, text } = input
  const element = selector ? locate(live, selector) : undefined

  if (selector && !element) {
    return { text: 'Stale element reference. Inspect the page again.' }
  }
  if (action === 'click' || action === 'type') {
    if (!element) return { text: 'Supply an element reference or CSS selector.' }
    if (action === 'click') await element.click({ signal })
    else await element.fill(text ?? '', { signal })
  }
  if (action === 'press') {
    await page.keyboard.press(text ?? 'Enter')
  }
  if (action === 'scroll') {
    await page.mouse.wheel(0, input.delta ?? 600)
  }

  const result = { url: page.url(), title: await page.title() }

  if (action === 'screenshot') {
    const bytes = await page.screenshot({ type: 'jpeg', quality: 80, signal })
    return { text: JSON.stringify(result), image: bytes.toString('base64') }
  }
  if (action === 'errors') {
    return { text: JSON.stringify({ ...result, errors }) }
  }

  const detail = action === 'inspect' || action === 'navigate' || action === 'open'
    ? element ? await attributes(element) : await inspect(live, signal)
    : {}

  return { text: JSON.stringify({ ...result, ...detail }) }
}

type LivePage = {
  document: AbortController
  page: Page
  errors: string[]
  snapshotId?: string
  actor?: string
}

async function guard(cdp: CDPSession, policy: NavigationPolicy, emit: Emit) {
  const { frameTree } = await cdp.send('Page.getFrameTree')
  cdp.on('Fetch.requestPaused', event => {
    const { requestId, request, frameId } = event
    const allowed = frameId !== frameTree.frame.id || policy.allow(request.url)
    if (!allowed) {
      policy.target = undefined
      emit({ kind: 'blocked', url: request.url })
    }
    const task = allowed
      ? cdp.send('Fetch.continueRequest', { requestId })
      : cdp.send('Fetch.failRequest', { requestId, errorReason: 'Aborted' })
    void task.catch(() => {})
  })
  await cdp.send('Fetch.enable', { patterns: [{ resourceType: 'Document' }] })
}

function watch(live: LivePage, policy: NavigationPolicy, emit: Emit, cdp: CDPSession) {
  const { page } = live
  page.on('framenavigated', frame => {
    if (frame !== page.mainFrame() || !browserUrl(frame.url())) return
    live.document.abort()
    live.document = new AbortController()
    policy.commit(frame.url())
    live.snapshotId = undefined
    live.errors.length = 0
    emit({ kind: 'document', documentId: policy.documentId, url: frame.url() })
  })
  page.on('domcontentloaded', () => {
    void page.title().then(title => emit({ kind: 'title', title })).catch(() => {})
  })
  page.on('crash', () => emit({ kind: 'crash' }))
  page.on('close', () => emit({ kind: 'crash' }))
  cdp.on('Page.screencastFrame', ({ data, metadata, sessionId }) => {
    void cdp.send('Page.screencastFrameAck', { sessionId }).catch(() => {})
    const {
      deviceWidth: width,
      deviceHeight: height,
      scrollOffsetX: x,
      scrollOffsetY: y,
    } = metadata
    emit({ kind: 'frame', data, x, y, width, height })
  })
}

/** Serialize viewport changes against clipped screenshots that restore old metrics. */
function viewportController(
  page: Page,
  cdp: CDPSession,
  emit: Emit,
  size: { width: number; height: number },
) {
  let viewport = { ...size }
  let desired = { ...size }
  let tail = Promise.resolve()

  const queue = <T>(work: () => Promise<T>) => {
    const next = tail.then(work, work)
    tail = next.then(() => {}, () => {})
    return next
  }

  return {
    resize(width: number, height: number) {
      desired = { width, height }
      return queue(async () => {
        const target = desired
        if (viewport.width === target.width && viewport.height === target.height) return
        viewport = target
        emit({ kind: 'viewport', ...viewport })
        await page.setViewportSize(viewport)
      })
    },
    still(x: number, y: number, scale: number) {
      const expected = desired
      return queue(async () => {
        if (
          desired.width !== expected.width || desired.height !== expected.height
          || viewport.width !== expected.width || viewport.height !== expected.height
        ) return
        const { data } = await cdp.send('Page.captureScreenshot', {
          format: 'png',
          clip: { ...viewport, x, y, scale },
        })
        return { text: '', image: data }
      })
    },
  }
}

export async function playwrightPage(
  page: Page,
  navigation: Navigation,
  emit: Emit,
  size: { width: number; height: number },
  colorScheme?: BrowserColorScheme,
) {
  const context = page.context()
  await page.setViewportSize(size)
  if (colorScheme) await page.emulateMedia({ colorScheme })

  const policy = new NavigationPolicy()
  const live: LivePage = {
    document: new AbortController(),
    page,
    errors: captureErrors(page),
  }
  const cdp = await context.newCDPSession(page)
  const viewport = viewportController(page, cdp, emit, size)

  navigation.watch(page)
  watch(live, policy, emit, cdp)
  await guard(cdp, policy, emit)

  const run: Run = async command => {
    if (command.kind === 'destroy') {
      return page.close()
    }
    if (command.kind === 'policy') {
      policy.access = command.policy
      return
    }
    if (command.kind === 'resize') {
      return viewport.resize(command.width, command.height)
    }
    if (command.kind === 'colorScheme') {
      return page.emulateMedia({ colorScheme: command.colorScheme })
    }
    if (command.kind === 'cast') {
      if (command.enabled) {
        await cdp.send('Page.startScreencast', { format: 'jpeg', quality: 92 })
      } else await cdp.send('Page.stopScreencast')
      return
    }
    if (command.kind === 'still') {
      return viewport.still(command.x, command.y, command.scale)
    }

    await navigation.settled
    policy.assertCurrent(command)

    if (command.kind === 'viewer') {
      const { input } = command
      if (input.action === 'navigate') {
        policy.target = browserUrl(input.url)
        try {
          await page.goto(input.url, { waitUntil: 'domcontentloaded' })
        } catch (error) {
          if (policy.target && !navigation.failure) navigation.fail(input.url, error)
        } finally {
          policy.target = undefined
        }
      } else await viewerAction(page, input)
    }
    if (command.kind === 'agent') {
      if (live.actor !== command.actor) live.snapshotId = undefined
      live.actor = command.actor
      return agentAction(live, command.input,
        AbortSignal.any([live.document.signal, AbortSignal.timeout(10000)]))
    }
  }

  return run
}
