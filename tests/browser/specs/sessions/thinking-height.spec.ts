import { expect, type Locator, type Page, test } from '@playwright/test'

async function openThinking(page: Page) {
  await page.goto('/?fixture=notes&id=notes&thinkingWork=single')
  const block = page.locator('[data-slot="reasoning-surface"]')
  await expect(block).toBeVisible()
  return block
}

async function waitForAnimations(block: Locator) {
  await block.evaluate(async (element) => {
    await Promise.allSettled(
      element
        .getAnimations({ subtree: true })
        .map((animation) => animation.finished),
    )
  })
}

async function expectAnimatedExpansion(block: Locator) {
  const insets = await block.evaluate(async (element) => {
    const button = element.querySelector<HTMLButtonElement>(
      '[data-slot="reasoning-highlight"]',
    )!
    const inset = () =>
      button.getBoundingClientRect().top - element.getBoundingClientRect().top
    const closed = inset()
    button.click()
    await new Promise((resolve) => requestAnimationFrame(resolve))
    await new Promise((resolve) => requestAnimationFrame(resolve))
    const animations = element.getAnimations({ subtree: true })
    const sample = (time: number) => {
      for (const animation of animations) {
        animation.pause()
        animation.currentTime = time
      }
      return inset()
    }
    const start = sample(0)
    const middle = sample(100)
    for (const animation of animations) animation.finish()
    return { closed, start, middle, end: inset() }
  })
  expect(Math.abs(insets.start - insets.closed)).toBeLessThanOrEqual(1)
  expect(insets.middle).toBeGreaterThan(insets.start + 1)
  expect(insets.middle).toBeLessThan(insets.end - 1)
}

async function expectNoRetainedSpace(block: Locator) {
  await expect(block.locator('[style*="grid-template-rows"]')).toHaveCount(0)
  await expect
    .poll(() =>
      block.evaluate((element) => {
        const wrapper = element.closest(
          '[data-slot="message-row"]',
        )!.firstElementChild!
        return (
          wrapper.getBoundingClientRect().height
          - element.getBoundingClientRect().height
        )
      })
    )
    .toBeLessThanOrEqual(1)
}

test('delayed thinking collapse releases its retained height', async ({ page }) => {
  const block = (await openThinking(page)).last()
  await waitForAnimations(block)
  await expectAnimatedExpansion(block)
  await waitForAnimations(block)
  await block.evaluate((element) => {
    const content = element.querySelector<HTMLElement>(
      '[style*="grid-template-rows"]',
    )!
    ;(element as HTMLElement).style.transitionDelay = '80ms'
    content.style.transitionDelay = '80ms'
  })
  await block.getByRole('button', { name: 'Toggle latest thinking' }).press('Enter')
  await expectNoRetainedSpace(block)
})

for (const reducedMotion of ['no-preference', 'reduce'] as const) {
  test(`interrupted thinking collapse releases its height (reducedMotion=${reducedMotion})`, async ({ page }) => {
    await page.emulateMedia({ reducedMotion })
    const block = (await openThinking(page)).last()
    await block.getByRole('button', { name: 'Toggle latest thinking' }).press('Enter')
    await expect(block).toHaveAttribute('data-open', 'true')
    await waitForAnimations(block)
    await block.getByRole('button', { name: 'Toggle latest thinking' }).evaluate(
      (button: HTMLButtonElement) => {
        const block = button.closest('[data-slot="reasoning-surface"]')!
        const observer = new MutationObserver(() => {
          if (block.getAttribute('data-open') !== 'false') return
          observer.disconnect()
          requestAnimationFrame(() => button.click())
        })
        observer.observe(block, {
          attributes: true,
          attributeFilter: ['data-open'],
        })
        button.click()
      },
    )
    await expect(block).toHaveAttribute('data-open', 'true')
    await waitForAnimations(block)
    await block.getByRole('button', { name: 'Toggle latest thinking' }).press('Enter')
    await expectNoRetainedSpace(block)
  })
}

test('the timeline virtualizes thoughts and restores reading position across chat remounts', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.goto('/?fixture=notes&id=notes&thinkingWork=long')
  const toggle = page.getByRole('button', { name: 'Toggle latest thinking' })
  await expect(toggle).toBeInViewport()
  await expect(toggle).toHaveCSS('pointer-events', 'auto')
  await toggle.click()

  const reader = page.getByRole('region', { name: 'Reasoning' })
  const timeline = page.locator('[data-slot="reasoning-timeline"]')
  const latest = page.getByRole('button', { name: 'Scroll reasoning to bottom' })
  const step = reader.getByText('Reasoning step 35.')
  await expect(latest).toBeVisible()
  await expect(timeline).toBeVisible()
  await expect(step).toHaveCount(0)
  await expect(reader).toBeInViewport({ ratio: 1 })
  await expect(timeline).toHaveCSS('pointer-events', 'auto')

  const track = reader.locator('[data-slot="overlay-scrollbar"]')
  await expect(track).toBeVisible()
  const button = (await latest.boundingBox())!
  expect(button.x + button.width).toBeLessThan((await track.boundingBox())!.x)

  const bar = timeline.getByRole('button', { name: /^Thought 35 / })
  const outer = await page.evaluate(() => scrollY)
  const readerTop = async () => (await reader.boundingBox())!.y
  const originalTop = await readerTop()
  await bar.click()
  await expect(step).toBeInViewport()
  await expect(timeline).toContainText('35 / 60')
  const relativeTop = async () =>
    (await step.boundingBox())!.y - (await reader.boundingBox())!.y
  await expect.poll(async () => Math.abs(await relativeTop())).toBeLessThan(60)
  await bar.press('ArrowRight')
  await expect(timeline).toContainText('36 / 60')
  await page.keyboard.press('ArrowLeft')
  await expect(timeline).toContainText('35 / 60')
  await expect(step).toBeInViewport()

  const previous = await relativeTop()
  await reader.hover()
  await page.mouse.wheel(0, 24)
  await expect.poll(relativeTop).toBeLessThan(previous)
  const top = await relativeTop()
  expect(await page.evaluate(() => scrollY)).toBeCloseTo(outer, 0)
  await page.evaluate(() => window.dispatchEvent(new Event('append-thought')))
  await expect(latest).toBeVisible()
  await expect.poll(relativeTop).toBeCloseTo(top, 0)

  await page.mouse.move(50, 300)
  await page.mouse.wheel(0, -5000)
  await expect.poll(() => page.evaluate(() => scrollY)).toBeLessThan(5)
  await expect(reader).toHaveCount(0)
  await page.mouse.wheel(0, 5000)
  await expect(reader).toBeInViewport()
  await expect(step).toBeInViewport()
  await expect.poll(relativeTop).toBeCloseTo(top, 0)
  await expect.poll(readerTop).toBeCloseTo(originalTop, 0)

  await expect(latest).toHaveCSS('pointer-events', 'auto')
  await latest.click()
  const last = reader.getByText('Reasoning step 61.')
  await expect(last).toBeInViewport()
  await expect(latest).toHaveCount(0)

  await page.evaluate(() => window.dispatchEvent(new Event('append-thought')))
  await expect(reader.getByText('Reasoning step 62.')).toBeInViewport()
  await expect.poll(() => distanceToBottom(reader)).toBeLessThanOrEqual(1)
  await expect(latest).toHaveCount(0)
})

function distanceToBottom(reader: Locator) {
  return reader.evaluate(el => el.scrollHeight - el.scrollTop - el.clientHeight)
}

test('live thinking follows text growth until the reader scrolls up', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.goto('/?fixture=notes&id=notes&thinkingWork=long&liveThinking')
  const toggle = page.getByRole('button', { name: 'Toggle latest thinking' })
  await expect(toggle).toHaveCSS('pointer-events', 'auto')
  await toggle.click()
  const reader = page.getByRole('region', { name: 'Reasoning' })
  const latest = page.getByRole('button', { name: 'Scroll reasoning to bottom' })
  const distance = () => distanceToBottom(reader)
  await expect(reader.getByText('Reasoning step 60.')).toBeInViewport()
  await expect.poll(distance).toBeLessThanOrEqual(1)
  await expect(latest).toHaveCount(0)

  await page.evaluate(() => window.dispatchEvent(new Event('extend-thought')))
  await expect(reader.getByText('End of update.')).toBeVisible()
  await expect.poll(distance).toBeLessThanOrEqual(1)
  await expect(reader).toHaveCSS('pointer-events', 'auto')
  await reader.hover()
  await page.mouse.wheel(0, -130)
  await expect(latest).toBeVisible()
  const top = await reader.evaluate(el => el.scrollTop)
  await page.evaluate(() => window.dispatchEvent(new Event('append-thought')))
  await expect(page.locator('[data-slot="reasoning-timeline"]')).toContainText('/ 61')
  await expect.poll(() => reader.evaluate(el => el.scrollTop)).toBeCloseTo(top, 0)

  const track = reader.locator('[data-slot="overlay-scrollbar"]')
  const bounds = (await track.boundingBox())!
  await track.click({ position: { x: bounds.width / 2, y: bounds.height - 2 } })
  await expect(latest).toHaveCount(0)
  await page.evaluate(() => window.dispatchEvent(new Event('append-thought')))
  await expect(reader.getByText('Reasoning step 62.')).toBeInViewport()
  await expect.poll(distance).toBeLessThanOrEqual(1)
})

test('the thinking timeline appears only while the text overflows', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.goto('/?fixture=notes&id=notes&thinkingWork')
  await page.getByRole('button', { name: 'Toggle latest thinking' }).click()
  const timeline = page.locator('[data-slot="reasoning-timeline"]')
  await expect(page.getByText('Second thinking block.')).toBeVisible()
  await expect(timeline).toHaveCount(0)
  await page.setViewportSize({ width: 800, height: 260 })
  await expect(timeline).toBeVisible()
  await page.setViewportSize({ width: 800, height: 900 })
  await expect(timeline).toHaveCount(0)
})
