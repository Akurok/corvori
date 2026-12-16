import { expect, test } from '@playwright/test'

const row = (id: string, kind: string) =>
  `[data-slot="virtualized-item"][data-message-id="${id}"][data-row-kind="${kind}"]`
const transcriptURL = '/?fixture=notes&id=notes&tailWork&footerScroll'
const copy = { name: 'Copy message' }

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
