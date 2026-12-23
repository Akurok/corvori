import { type BrowserCommand, type BrowserObservation, browserSite, browserUrl, localTarget, type ViewerInput } from '@cv/core/browser'
import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { promisify } from 'node:util'
import type { CDPSession, Locator, Page } from 'playwright'
import { Navigation } from './navigation'
import { browserProxy } from './network'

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

export type PagePolicy = {
  local?: URL
  sites?: string[]
  once?: string
  human: boolean
  blocked?: string
}

export function approvedOrigin(policy: PagePolicy, origin: string) {
  return policy.once === origin || policy.sites?.includes(browserSite(origin))
}

/** Intercept main-frame navigations, including redirects triggered by a click. */
async function guardNavigation(cdp: CDPSession, policy: PagePolicy) {
  const { frameTree } = await cdp.send('Page.getFrameTree')
  cdp.on('Fetch.requestPaused', event => {
    const { requestId, request, frameId } = event
    const url = browserUrl(request.url)
    const allowed = frameId !== frameTree.frame.id
      || (url && (policy.human || approvedOrigin(policy, url.origin)))
    if (frameId === frameTree.frame.id && allowed && policy.local) {
      const current = browserSite(policy.local.origin)
      policy.local = url && browserSite(url.origin) === current ? url : undefined
    }
    if (!allowed) policy.blocked = url?.origin ?? 'unsupported destination'
    const result = allowed
      ? cdp.send('Fetch.continueRequest', { requestId })
      : cdp.send('Fetch.failRequest', { requestId, errorReason: 'Aborted' })
    void result.catch(() => {})
  })
  await cdp.send('Fetch.enable', { patterns: [{ resourceType: 'Document' }] })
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

export async function launchPage(
  policy: PagePolicy,
  crashed: () => void,
  changed: () => void,
) {
  const { chromium } = await import('playwright')
  const navigation = new Navigation(changed)
  const proxy = await browserProxy(() => policy.local, navigation.record)
  const browser = await chromium.launch({
    chromiumSandbox: true,
    env: Object.fromEntries(
      [
        'HOME',
        'PATH',
        'TMPDIR',
        'TEMP',
        'TMP',
        'SystemRoot',
        'LOCALAPPDATA',
        'USERPROFILE',
        'LANG',
      ]
        .flatMap(key => process.env[key] ? [[key, process.env[key]!]] : []),
    ),
    proxy: { server: 'http://127.0.0.1:' + proxy.port, bypass: '<-loopback>' },
    args: ['--disable-quic', '--force-webrtc-ip-handling-policy=disable_non_proxied_udp'],
  }).catch(error => {
    proxy.close()
    throw error
  })
  browser.on('disconnected', () => {
    proxy.close()
    crashed()
  })
  try {
    const page = await browser.newPage({
      serviceWorkers: 'block',
      acceptDownloads: false,
    })
    page.setDefaultTimeout(5000)
    page.setDefaultNavigationTimeout(15000)
    page.context().on('page', popup => {
      if (popup !== page) void popup.close().catch(() => {})
    })
    page.on('crash', () => void browser.close())
    const cdp = await page.context().newCDPSession(page)
    await guardNavigation(cdp, policy)
    navigation.watch(page)
    return {
      navigation,
      page,
      cdp,
      snapshotId: '',
      errors: captureErrors(page),
      close: () => browser.close(),
    }
  } catch (error) {
    await browser.close()
    throw error
  }
}
export type LivePage = Awaited<ReturnType<typeof launchPage>>

export async function navigate(
  { page, navigation }: LivePage,
  policy: PagePolicy,
  target: string,
  canUseLocal: boolean,
  signal?: AbortSignal,
) {
  const url = browserUrl(target)
  if (!url) throw new Error('Invalid browser address.')
  if (localTarget(url) && !canUseLocal) {
    throw new Error('Ask an admin to open this local app.')
  }
  policy.local = localTarget(url) ? url : undefined
  policy.blocked = undefined
  if (!policy.human && !navigation.failure && page.url() === url.href) return
  const previous = navigation.failure
  try {
    await page.goto(url.href, { waitUntil: 'domcontentloaded', signal })
  } catch (error) {
    if (!signal?.aborted && !policy.blocked && navigation.failure === previous) {
      navigation.fail(url.href, error)
    }
    throw error
  }
}

export async function viewerAction(page: Page, input: ViewerInput) {
  switch (input.action) {
    case 'resize':
      return page.setViewportSize({ width: input.width, height: input.height })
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
  if (action === 'press') await page.keyboard.press(text ?? 'Enter')
  if (action === 'scroll') await page.mouse.wheel(0, input.delta ?? 600)
  const result = { url: page.url(), title: await page.title() }
  if (action === 'screenshot') {
    const bytes = await page.screenshot({ type: 'jpeg', quality: 80, signal })
    return { text: JSON.stringify(result), image: bytes.toString('base64') }
  }
  if (action === 'errors') return { text: JSON.stringify({ ...result, errors }) }
  const detail = action === 'inspect' || action === 'navigate'
    ? element ? await attributes(element) : await inspect(live, signal)
    : {}
  return { text: JSON.stringify({ ...result, ...detail }) }
}
