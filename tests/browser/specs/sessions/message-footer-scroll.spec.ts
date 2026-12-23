import { expect, type Locator, type Page, test } from '@playwright/test'

const row = (id: string, kind: string) =>
  `[data-slot="virtualized-item"][data-message-id="${id}"][data-row-kind="${kind}"]`
const transcriptURL = '/?fixture=notes&id=notes&tailWork&footerScroll'
const copy = { name: 'Copy message' }

function waitForLayoutFrames(page: Page) {
  return page.evaluate(() => new Promise((resolve) => {
    requestAnimationFrame(() => requestAnimationFrame(resolve))
  }))
}

function trackMessageMovement(message: Locator) {
  return message.evaluateHandle((element) => {
    const top = element.getBoundingClientRect().top
    let movement = 0
    let frame = requestAnimationFrame(sample)

    function sample() {
      movement = Math.max(movement, Math.abs(element.getBoundingClientRect().top - top))
      frame = requestAnimationFrame(sample)
    }

    return () => {
      cancelAnimationFrame(frame)
      return movement
    }
  })
}

for (const mode of ['follow', 'into-view']) {
  test(`keeps a sent message steady when its footer actions appear (${mode})`, async ({ page }) => {
    const scrollMode = mode === 'into-view' ? '&intoView' : ''
    await page.goto(
      '/?fixture=subagent-approvals&id=parent&deferSend&history&userOnly' + scrollMode,
    )
    const text = 'Message awaiting confirmation'
    const message = page.locator(
      '[data-row-kind="group"][data-message-id^="optimistic:"]',
    )
      .filter({ hasText: text })
    const editor = page.locator('[data-slot="chat-box"]').getByRole('textbox')
    await editor.fill(text)
    await editor.press('Enter')
    const pending = page.locator(
      '[data-row-kind="footer"][data-message-id^="optimistic:"]',
    )
    const confirmed = page.locator(row('sent-0', 'footer'))
    await expect(pending).toBeAttached()
    await expect(message).toBeInViewport()
    await expect(pending.getByRole('button', copy)).toHaveCount(0)
    await waitForLayoutFrames(page)
    const movement = await trackMessageMovement(message)

    await page.evaluate(() =>
      window.dispatchEvent(new CustomEvent('complete-send', { detail: true }))
    )
    await expect(confirmed.getByRole('button', copy)).toBeVisible()
    await expect(confirmed.getByRole('button', { name: 'Branch session' })).toBeVisible()
    await waitForLayoutFrames(page)
    expect(await movement.evaluate((stop) => stop())).toBeLessThanOrEqual(1)
  })
}

test('keeps the transcript steady as a grouped continuation starts', async ({ page }) => {
  await page.goto(transcriptURL)
  const previousFooter = page.locator(row('work', 'footer'))
  const nextFooter = page.locator(row('continuation', 'footer'))
  await expect(previousFooter.getByRole('button', copy)).toBeInViewport()

  const bottomGap = () =>
    page.evaluate(() =>
      document.documentElement.scrollHeight - window.innerHeight - window.scrollY
    )
  await expect.poll(bottomGap).toBeLessThanOrEqual(1)

  const lowestOffset = await page.evaluate(async () => {
    const initialOffset = window.scrollY
    let lowestOffset = initialOffset
    window.dispatchEvent(new Event('start-fixture-continuation'))
    for (let frame = 0; frame < 12; frame++) {
      await new Promise(requestAnimationFrame)
      lowestOffset = Math.min(lowestOffset, window.scrollY)
    }
    return lowestOffset - initialOffset
  })

  await expect(previousFooter.getByRole('button', copy)).toHaveCount(0)
  expect(lowestOffset).toBeGreaterThanOrEqual(-1)

  await page.evaluate(() => window.dispatchEvent(new Event('show-fixture-continuation')))
  await expect(nextFooter).toHaveCount(1)
  await expect(nextFooter.getByRole('button', copy)).toHaveCount(0)
  await expect.poll(bottomGap).toBeLessThanOrEqual(1)

  await page.evaluate(() =>
    window.dispatchEvent(new Event('finish-fixture-continuation'))
  )
  await expect(nextFooter.getByRole('button', copy)).toBeInViewport()
  await expect.poll(bottomGap).toBeLessThanOrEqual(1)
})

test('preserves the reading position above a changing footer', async ({ page }) => {
  await page.goto(transcriptURL)
  const previousFooter = page.locator(row('work', 'footer'))
  const nextFooter = page.locator(row('continuation', 'footer'))
  await expect(previousFooter.getByRole('button', copy)).toBeInViewport()

  const scrollY = () => page.evaluate(() => window.scrollY)
  const bottom = await scrollY()
  await page.mouse.move(640, 300)
  await page.mouse.wheel(0, -180)
  await expect.poll(async () => Math.abs((await scrollY()) - (bottom - 180)))
    .toBeLessThanOrEqual(1)
  const readingPosition = await scrollY()

  await page.evaluate(() => window.dispatchEvent(new Event('start-fixture-continuation')))
  await expect(previousFooter.getByRole('button', copy)).toHaveCount(0)
  await page.evaluate(() => window.dispatchEvent(new Event('show-fixture-continuation')))
  await expect(nextFooter).toHaveCount(1)
  await page.evaluate(() =>
    window.dispatchEvent(new Event('finish-fixture-continuation'))
  )
  await expect(nextFooter.getByRole('button', copy)).toBeAttached()

  expect(Math.abs(await scrollY() - readingPosition)).toBeLessThanOrEqual(1)
})
