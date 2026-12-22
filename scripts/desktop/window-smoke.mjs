/* global process,window,console,Response,Event,AbortSignal,navigator,document */
import { _electron as electron, expect } from '@playwright/test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdtemp, watch } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

function launch(home) {
  return electron.launch({
    executablePath: process.argv[3],
    args: process.argv[3] ? [] : [resolve('build/desktop/app')],
    env: {
      ...process.env,
      CORVORI_PROFILE_DIR: home,
      CONVEX_PORT: '19310',
      CONVEX_SITE_PORT: '19311',
      SIDECAR_PORT: '19312',
      FRONTEND_PORT: '19473',
      CORVORI_BUN: process.argv[2],
    },
    timeout: 30000,
  })
}

async function interruptStartup() {
  const profile = await mkdtemp(join(tmpdir(), 'corvori-interrupted-'))
  const owner = join(profile, 'data.owner.json')
  const interrupted = await launch(profile)
  try {
    const screen = await interrupted.firstWindow()
    await screen.locator('#local').click()
    await screen.getByText('Checking database migrations').waitFor({ timeout: 60000 })
    assert(existsSync(owner))
    const events = watch(profile, { signal: AbortSignal.timeout(60000) })
    const closed = interrupted.waitForEvent('close')
    // Exit without a quit event. The runner must notice the IPC disconnect.
    void interrupted.evaluate(({ app }) => app.exit(12)).catch(() => {})
    await closed
    if (existsSync(owner)) {
      for await (const _event of events) {
        if (!existsSync(owner)) break
      }
    }
    assert(!existsSync(owner))
    console.log('Interrupted startup released the workspace.')
  } finally {
    await interrupted.close().catch(() => {})
  }
}

async function checkTitlebar(view) {
  const area = await view.evaluate(() =>
    navigator.windowControlsOverlay.getTitlebarAreaRect().toJSON()
  )
  assert(area.width > 0 && area.height > 0)
  // Both layers remain mounted during the crossfade.
  const active = view.locator('[data-slot="sidebar-header"]:not([inert])')
  for (const name of ['Toggle sessions', 'Toggle session details']) {
    const toggle = active.getByRole('button', { name, exact: true })
    for (const expanded of [true, false]) {
      await toggle.click()
      const current = active.getByRole('button', { name, exact: true, expanded })
      await current.waitFor()
      // Playwright clicks bypass Electron's native drag hit testing.
      await view.waitForFunction(() =>
        !document.getAnimations().some(animation =>
          animation.transitionProperty === 'width'
        )
      )
      const box = await current.boundingBox()
      const drag = await view.locator('[data-slot="window-title"] > span').boundingBox()
      assert(box && box.x >= area.left && box.x + box.width <= area.right, name)
      assert(box.y >= 0 && box.y + box.height <= area.bottom, name)
      assert(drag && (box.x + box.width <= drag.x || box.x >= drag.x + drag.width), name)
    }
  }
}

async function checkDevTools(app, page) {
  const win = await app.browserWindow(page)
  const id = await win.evaluate(win => win.id)
  const viewport = () => page.evaluate(() => [window.innerWidth, window.innerHeight])
  const before = await viewport()
  try {
    await app.evaluate(({ BrowserWindow, Menu }, id) => {
      const win = BrowserWindow.fromId(id)
      const view = Menu.getApplicationMenu().items.find(item => item.label === 'View')
      const toggle = view.submenu.items.find(item => item.label === 'Toggle Developer Tools')
      toggle.click({}, win, win.webContents)
    }, id)
    await expect.poll(() => win.evaluate(win => win.webContents.isDevToolsOpened()), {
      timeout: 10000,
    }).toBe(true)
    assert.deepEqual(await viewport(), before)
  } finally {
    await win.evaluate(win => win.webContents.closeDevTools())
  }
}

// The next launch also proves the interrupted runner released its ports.
await interruptStartup()
const home = await mkdtemp(join(tmpdir(), 'corvori-window-test-'))
const app = await launch(home)
const launcher = await app.firstWindow()
try {
  launcher.on('pageerror', err => console.error(err.message))
  await launcher.locator('#address').fill('http://example.test')
  await launcher.locator('#connect').click()
  await launcher.getByText('Use HTTPS', { exact: false }).waitFor({ timeout: 5000 })
  assert.equal(app.windows().length, 1)
  // A synthetic HTTPS origin exercises the actual remote partition without leaving the machine.
  await app.evaluate(({ app }) => {
    app.once('session-created', session => {
      session.protocol.handle('https', () =>
        new Response('<h1>Remote fixture</h1>', {
          headers: { 'content-type': 'text/html' },
        }))
    })
  })
  const remoteOpened = app.waitForEvent('window')
  await launcher.locator('#address').fill('https://corvori.invalid')
  await launcher.locator('#connect').click()
  const remote = await remoteOpened
  await remote.getByRole('heading', { name: 'Remote fixture' }).waitFor({
    timeout: 15000,
  })
  assert.equal(await remote.evaluate(() => typeof window.corvori), 'undefined')
  assert.equal(existsSync(join(home, 'data')), false)
  await checkDevTools(app, remote)
  await app.evaluate(({ Menu }) =>
    Menu.getApplicationMenu().items[0].submenu.items[1].click()
  )
  await launcher.locator('#local').click()
  const view = await Promise.race([
    app.waitForEvent('window', { timeout: 180000 }),
    launcher.locator('#choice').waitFor({ state: 'visible', timeout: 180000 }).then(
      async () => {
        throw Error(await launcher.locator('#message').innerText())
      },
    ),
  ])
  view.on('pageerror', err => console.error(err.message))
  await view.locator('#username').waitFor({ timeout: 30000 })
  const info = await view.evaluate(() => window.corvori.info())
  assert.equal(info.dataDir, join(home, 'data'))
  assert.equal(info.lanEnabled, false)
  await view.getByText('No account? Sign up').click()
  await view.locator('#username').fill('testaccount')
  await view.locator('#password').fill(randomUUID())
  await view.getByRole('button', { name: 'Create account' }).click()
  const settings = view.getByRole('button', { name: 'Settings', exact: true }).first()
  await settings.waitFor({ timeout: 20000 })
  await checkTitlebar(view)
  // Convex blocks unloading while initial account writes are pending.
  await view.waitForFunction(() =>
    window.dispatchEvent(new Event('beforeunload', { cancelable: true }))
  )
  await view.reload({ waitUntil: 'domcontentloaded' })
  await settings.click({ timeout: 20000 })
  await view.getByText('General', { exact: true }).first().click({ timeout: 15000 })
  const rows = view.locator('[data-slot="settings-list-item"]')
  await rows.filter({ hasText: 'Start minimized' }).click({ timeout: 15000 })
  assert.equal(await view.evaluate(async () => (await window.corvori.info()).minimized),
    true)
  await rows.filter({ hasText: 'Allow access from other devices' }).click()
  await view.getByRole('button', { name: 'Cancel', exact: true }).last().click()
  assert.equal(await view.evaluate(async () => (await window.corvori.info()).lanEnabled),
    false)
  await view.evaluate(() => window.corvori.changeServer())
  await launcher.locator('#cancel').click()
  await app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows().find(win =>
      win.webContents.getURL().startsWith('http:')
    ).close()
  )
  await app.evaluate(({ app }) => app.emit('second-instance'))
  assert.equal(
    await app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows().some(win => win.isVisible())
    ),
    true,
  )
  console.log('Desktop launch, DevTools, login, bridge, reload and reopen passed.')
} finally {
  await app.close()
}
