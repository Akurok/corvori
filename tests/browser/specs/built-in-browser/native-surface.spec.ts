import { browserPath, type BrowserState } from '@cv/core/browser'
import { expect, test } from '@playwright/test'
import { randomUUID } from 'node:crypto'
import sharp from 'sharp'

test('only an overlapping popup switches a native tab to a live mirror', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium', 'Electron uses Chromium visibility tracking')
  const id = randomUUID()
  const url = 'https://example.test/'
  const state: BrowserState = {
    tabs: [{ id, url, title: 'Preview' }],
    selected: id,
    native: randomUUID(),
    revision: 1,
    width: 500,
    height: 600,
    url,
  }
  const frame = await sharp({
    create: { width: 100, height: 100, channels: 3, background: 'blue' },
  }).png().toBuffer()
  let mirror = false
  await page.route('**/ticket', route => route.fulfill({ json: { ticket: 'fixture' } }))
  await page.routeWebSocket('**' + browserPath, socket => {
    socket.onMessage(raw => {
      const { ticket, input } = JSON.parse(String(raw))
      if (ticket) socket.send(JSON.stringify(state))
      if (input?.action !== 'mirror') return
      expect(input.token).toBe(state.native)
      mirror = input.enabled
      if (mirror) socket.send(frame)
    })
  })
  await page.addInitScript(() => {
    Object.assign(window, {
      corvori: {
        browserView: async (area?: object) => {
          document.body.toggleAttribute('data-native', !!area)
          return !!area
        },
        onBrowserShortcut: () => {},
      },
    })
  })
  await page.goto('/?fixture=built-in-browser')
  const native = page.locator('body[data-native]')
  await expect(native).toHaveCount(1)
  await expect.poll(() => mirror).toBe(false)
  const popup = await page.evaluateHandle(() => {
    const popup = document.createElement('div')
    popup.style.cssText =
      'position:fixed;top:230px;left:40px;width:100px;height:120px;background:red;z-index:100'
    document.body.append(popup)
    return popup
  })
  await popup.evaluate(element => {
    element.style.left = 'auto'
    element.style.right = '40px'
  })
  await expect.poll(() => mirror).toBe(true)
  await expect(native).toHaveCount(0)
  const image = page.getByRole('img', { name: 'Live browser page' })
  await expect.poll(() => image.evaluate((img: HTMLImageElement) => img.naturalWidth))
    .toBe(100)
  await popup.evaluate(element => {
    element.style.left = '40px'
    element.style.right = 'auto'
  })
  await expect(native).toHaveCount(1)
  await expect.poll(() => mirror).toBe(false)
  const hidden = page.getByRole('img', { name: 'Live browser page', includeHidden: true })
  await expect(hidden).not.toHaveAttribute('src')
  expect(await hidden.evaluate(node => {
    node.focus()
    return document.activeElement === node
  })).toBe(false)
})
