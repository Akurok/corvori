import { expect, test } from '@playwright/test'

for (const highlighting of ['on', 'off']) {
  test(`keeps gutters fixed while scrolling code (highlighting=${highlighting})`, async ({ page }) => {
    await page.goto(`/?fixture=code&highlighting=${highlighting}`)
    for (const kind of ['numbered', 'diff']) {
      const block = page.getByTestId(kind)
      const surface = block.locator('[data-slot="code-surface"]')
      const line = block.locator('.line').first()
      const gutter = line.locator('.code-gutter')
      await expect(gutter).toBeVisible()
      if (highlighting === 'on') {
        await expect(line.locator('span[style]')).not.toHaveCount(0)
      }
      const gutterBefore = (await gutter.boundingBox())!
      const lineBefore = (await line.boundingBox())!
      await surface.evaluate((element) => {
        element.scrollLeft = 180
      })
      await expect
        .poll(async () => await surface.evaluate((el) => el.scrollLeft))
        .toBe(180)
      const gutterAfter = (await gutter.boundingBox())!
      expect(gutterAfter.x).toBeCloseTo(gutterBefore.x, 0)
      expect((await line.boundingBox())!.x).toBeCloseTo(lineBefore.x - 180, 0)
      await surface.evaluate((element) => {
        element.scrollTop = 36
      })
      await expect
        .poll(async () => (await gutter.boundingBox())!.y)
        .toBeCloseTo(gutterAfter.y - 36, 0)
    }
    const diff = page.getByTestId('diff')
    await expect(diff.locator('.diff-remove .diff-change')).toHaveText('dark')
    await expect(diff.locator('.diff-add .diff-change')).toHaveText('light')
    for (const kind of ['wrapped', 'wrapped-diff']) {
      const wrapped = page.getByTestId(kind)
      const geometry = await wrapped
        .locator('[data-slot="code-surface"]')
        .evaluate((el) => ({ width: el.clientWidth, content: el.scrollWidth }))
      expect(geometry.content).toBe(geometry.width)
    }
  })
}

test('keeps the copy button clear of scrollbars and sticky inside collapsible blocks', async ({ page }) => {
  await page.setViewportSize({ width: 800, height: 500 })
  await page.goto('/?fixture=code&highlighting=off')

  const scrollable = page.getByTestId('scrollable-copy')
  await expect(scrollable.locator('button')).toBeAttached()
  const verticalClearance = await scrollable.evaluate((block) => {
    const surface = block.querySelector('[data-slot="code-surface"]')!
    const button = block.querySelector('button')!
    const surfaceRect = surface.getBoundingClientRect()
    const buttonRect = button.getBoundingClientRect()
    const scrollportRight = surfaceRect.left + surface.clientLeft + surface.clientWidth
    return {
      hasVerticalScroll: surface.scrollHeight > surface.clientHeight,
      buttonRight: buttonRect.right,
      scrollportRight,
    }
  })
  expect(verticalClearance.hasVerticalScroll).toBe(true)
  expect(verticalClearance.buttonRight).toBeLessThanOrEqual(
    verticalClearance.scrollportRight - 7,
  )

  const singleLine = page.getByTestId('single-line-copy')
  const horizontalClearance = await singleLine.evaluate((block) => {
    const surface = block.querySelector('[data-slot="code-surface"]')!
    const button = block.querySelector('button')!
    const surfaceRect = surface.getBoundingClientRect()
    const buttonRect = button.getBoundingClientRect()
    const scrollportBottom = surfaceRect.top + surface.clientTop + surface.clientHeight
    return {
      hasHorizontalScroll: surface.scrollWidth > surface.clientWidth,
      buttonBottom: buttonRect.bottom,
      scrollportBottom,
    }
  })
  expect(horizontalClearance.hasHorizontalScroll).toBe(true)
  expect(horizontalClearance.buttonBottom).toBeLessThanOrEqual(
    horizontalClearance.scrollportBottom,
  )

  const nested = page.getByTestId('nested-sticky-copy')
  await nested.evaluate((block) => {
    const top = window.scrollY + block.getBoundingClientRect().top
    window.scrollTo(0, top + 240)
  })
  await expect
    .poll(() =>
      nested.evaluate((block) =>
        Math.round(block.querySelector('button')!.getBoundingClientRect().top)
      )
    )
    .toBe(8)
  const nestedTop = await nested.evaluate((block) =>
    Math.round(block.getBoundingClientRect().top)
  )
  expect(nestedTop).toBeLessThan(-100)

  const collapsible = page.getByTestId('nested-collapsible')
  await collapsible.locator('[data-block-trigger]').click()
  await expect(nested).toHaveCount(0)
})
