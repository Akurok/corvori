/* global process,window,console,fetch,Response,Event,AbortSignal,navigator,document */
import { _electron as electron, expect } from '@playwright/test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { existsSync, statSync } from 'node:fs'
import { mkdtemp, readFile, watch } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const backendPort = '19310'

function launch(home) {
  return electron.launch({
    executablePath: process.argv[3],
    args: process.argv[3] ? [] : [resolve('build/desktop/app')],
    env: {
      ...process.env,
      CORVORI_PROFILE_DIR: home,
      CONVEX_PORT: backendPort,
      CONVEX_SITE_PORT: '19311',
      SIDECAR_PORT: '19312',
      FRONTEND_PORT: '19473',
      CORVORI_BUN: process.argv[2],
    },
    timeout: 30000,
  })
}

async function closeToBackground(app, page) {
  const win = await app.browserWindow(page)
  const hidden = await win.evaluate(async win => {
    await new Promise(resolve => {
      win.once('close', resolve)
      win.close()
    })
    const hidden = !win.isVisible()
    // Xvfb has no tray host or window manager to honor minimize.
    if (!hidden && !win.isMinimized()) win.hide()
    return hidden
  })
  if (process.platform !== 'linux' || process.env.CORVORI_TEST_TRAY === '1') {
    assert(hidden, 'Closing a window with a tray host should hide it')
  }
  return win
}

async function checkBackgroundChangeServer(app, launcher) {
  const win = await closeToBackground(app, launcher)
  await app.evaluate(({ Menu }) => {
    const menu = Menu.getApplicationMenu().items[0].submenu
    menu.items.find(item => item.label === 'Change server').click()
  })
  await expect.poll(() => win.evaluate(win => win.isVisible() && !win.isMinimized()))
    .toBe(true)
}

function captureLogs(app) {
  const lines = []
  const attach = (stream, label) => {
    let buffer = ''
    stream?.on('data', chunk => {
      const parts = (buffer + String(chunk)).split(/\r?\n/)
      buffer = parts.pop() ?? ''
      for (const line of parts) {
        if (!line || line.startsWith('/tmp/appimage_extracted_')) continue
        lines.push(`[${label}] ${line}`)
        if (lines.length > 80) lines.shift()
      }
    })
  }
  const proc = app.process()
  attach(proc.stdout, 'out')
  attach(proc.stderr, 'err')
  return () => lines.join('\n')
}

async function dumpFailure(app, logs) {
  const message = await app.windows()[0]?.locator('#message').textContent()
    .catch(() => null)
  const output = logs()
  if (message) console.error('Launcher message:', message)
  if (output) console.error('Desktop process output:\n' + output)
}

async function interruptStartup() {
  const profile = await mkdtemp(join(tmpdir(), 'corvori-interrupted-'))
  const owner = join(profile, 'data.owner.json')
  const interrupted = await launch(profile)
  const logs = captureLogs(interrupted)
  try {
    const screen = await interrupted.firstWindow()
    await screen.locator('#local').click()
    await expect(screen.locator('#message')).toHaveText('Starting up...')
    await checkBackgroundChangeServer(interrupted, screen)
    // Interrupt only once the runner has a live backend to clean up.
    await expect.poll(async () => {
      if (await screen.locator('#choice').isVisible()) {
        throw new Error(
          'Startup failed: ' + await screen.locator('#message').innerText(),
        )
      }
      const response = await fetch('http://127.0.0.1:' + backendPort + '/version')
        .catch(() => null)
      return response?.ok
    }, { timeout: 60000 }).toBe(true)
    await expect(screen.locator('#message')).toHaveText('Starting up...')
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
  } catch (error) {
    await dumpFailure(interrupted, logs)
    throw error
  } finally {
    await interrupted.close().catch(() => {})
  }
}

async function checkServerCancel(app, launcher) {
  const win = await app.browserWindow(launcher)
  // Xvfb has no window manager to honor a minimize request.
  const closed = await win.evaluateHandle(win => {
    let requested = false
    win.once('close', () => requested = true)
    return () => requested
  })
  await launcher.getByRole('button', { name: 'Cancel' }).click()
  await expect.poll(() => closed.evaluate(requested => requested())).toBe(true)
  await closed.dispose()
  await app.evaluate(({ app }) => app.emit('second-instance'))
  await expect.poll(() => win.evaluate(win => win.isVisible() && !win.isMinimized()))
    .toBe(true)
  await launcher.getByRole('button', { name: 'Desktop settings' }).click()
  await launcher.getByRole('button', { name: 'Cancel' }).click()
  await expect(launcher.locator('#choice')).toBeVisible()
}

async function checkLoginError(page) {
  const login = page.getByRole('switch', { name: 'Launch at system startup' })
  await login.click()
  const row = page.locator('[data-slot="settings-list-item"]').filter({ has: login })
  await expect(row.getByRole('alert')).toHaveText(
    'Install the desktop application to register login.',
  )
  await expect(login).not.toBeChecked()
}

async function checkLauncherSettings(app, launcher, home) {
  await launcher.getByRole('button', { name: 'Desktop settings' }).click()
  // Never change OS login settings in the packaged smoke test.
  if (!await app.evaluate(({ app }) => app.isPackaged)) await checkLoginError(launcher)
  const directory = launcher.getByRole('button', { name: 'Data directory' })
  await expect(directory).toHaveAttribute('aria-expanded', 'false')
  await directory.click()
  await expect(launcher.getByText(join(home, 'data'))).toBeVisible()
  const minimized = launcher.getByRole('switch', { name: 'Start minimized' })
  await minimized.click()
  await expect(minimized).toBeChecked()
  await launcher.reload()
  await expect(minimized).toBeChecked()
  await launcher.getByRole('button', { name: 'Change server' }).click()
}

async function showDesktopLayout(app, view) {
  // The compositor can resize the workspace to a narrow window when it opens.
  await view.locator('[data-slot="chat-area"]').waitFor()
  const win = await app.browserWindow(view)
  await expect.poll(() => win.evaluate(win => win.isVisible())).toBe(true)
  await win.evaluate(win => win.maximize())
  await view.waitForFunction(() => window.innerWidth >= 1024)
}

async function checkTitlebar(view) {
  await expect(view.locator('[data-slot="window-title"]')).toBeEmpty()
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
      const toggle = view.submenu.items.find(item =>
        item.label === 'Toggle Developer Tools'
      )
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

async function checkReconnect(app, view, launcher, home) {
  // The runner rewrites its ownership record whenever a service starts or stops.
  const owner = join(home, 'data.owner.json')
  const before = statSync(owner).mtimeMs
  const win = await app.browserWindow(view)
  await win.evaluate(win => win.webContents.emit('render-process-gone'))
  await expect(launcher.getByRole('alert')).toBeVisible()
  const opened = app.waitForEvent('window')
  await launcher.locator('#local').click()
  const restored = await opened
  await showDesktopLayout(app, restored)
  await restored.getByRole('button', { name: 'Settings', exact: true }).first()
    .waitFor({ timeout: 20000 })
  assert.equal(statSync(owner).mtimeMs, before)
  return restored
}

async function checkQuitFromTray(app, view, home) {
  await closeToBackground(app, view)
  const report = join(home, 'quit-windows.json')
  const closed = app.waitForEvent('close', { timeout: 30000 })
  await app.evaluate(({ app, BrowserWindow, Menu }, report) => {
    const shown = []
    for (const win of BrowserWindow.getAllWindows()) {
      const record = () => shown.push(win.id)
      win.on('show', record)
      win.on('restore', record)
    }
    app.once('quit', () => {
      const { writeFileSync } = process.getBuiltinModule('node:fs')
      writeFileSync(report, JSON.stringify(shown))
    })
    const menu = Menu.getApplicationMenu().items[0].submenu
    menu.items.find(item => item.label === 'Quit').click()
  }, report)
  await closed
  const shown = JSON.parse(await readFile(report, 'utf8'))
  assert.deepEqual(shown, [], 'Tray quit should keep windows hidden')
  assert(!existsSync(join(home, 'data.owner.json')))
}

// The next launch also proves the interrupted runner released its ports.
await interruptStartup()
const home = await mkdtemp(join(tmpdir(), 'corvori-window-test-'))
const app = await launch(home)
const logs = captureLogs(app)
const launcher = await app.firstWindow()
try {
  launcher.on('pageerror', err => console.error(err.message))
  await checkServerCancel(app, launcher)
  await checkLauncherSettings(app, launcher, home)
  await launcher.locator('#address').fill('http://example.test')
  await launcher.locator('#connect').click()
  const error = launcher.getByRole('alert')
  await expect(error).toContainText('Use HTTPS')
  await launcher.reload()
  await expect(error).toContainText('Use HTTPS')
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
  await showDesktopLayout(app, view)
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
  const minimized = view.getByRole('switch', { name: 'Start minimized' })
  await expect(minimized).toBeChecked()
  await rows.filter({ hasText: 'Start minimized' }).click({ timeout: 15000 })
  await expect(minimized).not.toBeChecked()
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
  const restored = await checkReconnect(app, view, launcher, home)
  await checkQuitFromTray(app, restored, home)
  console.log('Desktop launch, login, recovery and tray quit checks passed.')
} catch (error) {
  await dumpFailure(app, logs)
  throw error
} finally {
  await app.close()
}
