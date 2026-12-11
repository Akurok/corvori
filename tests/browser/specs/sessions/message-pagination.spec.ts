import { expect, test } from '@playwright/test'
import { recordPaginationFrames } from '~/tests/browser/pagination-frames'

for (const restored of [false, true]) {
  test(`holds the original text in every frame between page responses (restored=${restored})`, async ({
    page,
  }) => {
    await page.goto('/?fixture=message-pagination&text&slow')
    const text = page.getByText('Original visible text before loading', {
      exact: true,
    })
    await expect(text).toBeVisible()
    if (restored) {
      await page.evaluate(() =>
        window.dispatchEvent(new Event('anchor-pagination')),
      )
      await expect(page.locator('main')).toHaveAttribute(
        'data-window-requests',
        '2',
      )
      await page.evaluate(() =>
        window.dispatchEvent(new Event('resolve-pagination-page')),
      )
      await expect
        .poll(() => text.evaluate((el) => el.getBoundingClientRect().top))
        .toBeGreaterThan(64)
    }
    const originalTop = await text.evaluate(
      (el) => el.getBoundingClientRect().top,
    )
    const selector = await text.evaluate((el) => {
      const key = el.closest<HTMLElement>('[data-row-key]')!.dataset.rowKey!
      return `[data-row-key="${CSS.escape(key)}"] article`
    })
    const stopRecording = await recordPaginationFrames(page, selector)
    await page
      .getByRole('button', { name: 'Load older messages', exact: true })
      .click()
    await expect(page.locator('main')).toHaveAttribute(
      'data-window-requests',
      restored ? '3' : '2',
    )
    await page.evaluate(() =>
      window.dispatchEvent(new Event('resolve-pagination-page')),
    )
    if (!restored)
      await expect(page.locator('main')).toHaveAttribute(
        'data-window-requests',
        '3',
      )
    // Leave the next query pending while collecting actual rendered frames.
    await page.evaluate(async () => {
      for (let frame = 0; frame < 6; frame++)
        await new Promise(requestAnimationFrame)
      window.dispatchEvent(new Event('resolve-pagination-page'))
    })
    await expect(page.locator('main')).toHaveAttribute(
      'data-pagination-loading',
      'false',
    )
    const samples = await stopRecording()
    expect(samples.length).toBeGreaterThan(6)
    expect(
      Math.max(
        ...samples.map(({ top }) =>
          top === null ? Infinity : Math.abs(top - originalTop),
        ),
      ),
    ).toBeLessThanOrEqual(1)
  })
}

for (const scenario of ['text', 'grouped']) {
  test(`preserves existing text when older content changes its header (${scenario})`, async ({
    page,
  }) => {
    await page.goto(`/?fixture=message-pagination&${scenario}`)
    const text = page.getByText('Original visible text before loading', {
      exact: true,
    })
    await expect(text).toBeVisible()
    const top = await text.evaluate((el) => el.getBoundingClientRect().top)
    await page
      .getByRole('button', { name: 'Load older messages', exact: true })
      .click()
    await expect(page.locator('main')).toHaveAttribute(
      'data-pagination-loading',
      'false',
    )
    await expect(
      page.getByText('Older visible message', { exact: true }),
    ).toBeAttached()
    await expect
      .poll(() => text.evaluate((el) => el.getBoundingClientRect().top))
      .toBeCloseTo(top, 0)
  })
}

test('preserves the offset of text partly obscured by the navigation inset', async ({
  page,
}) => {
  await page.goto('/?fixture=message-pagination&text&slow')
  const main = page.locator('main')
  await expect(main).toHaveAttribute('data-position-ready', 'true')
  const text = page.getByText('Original visible text before loading', {
    exact: true,
  })
  await expect(text).toBeVisible()
  await text.evaluate((el) =>
    window.scrollBy({
      top: el.getBoundingClientRect().top - 32,
    }),
  )
  await expect
    .poll(() => text.evaluate((el) => el.getBoundingClientRect().top))
    .toBeCloseTo(32, 0)
  // Trigger the same handler without Playwright scrolling the button into view.
  await page
    .getByRole('button', { name: 'Load older messages', exact: true })
    .evaluate((el) => {
      if (el instanceof HTMLButtonElement) el.click()
    })
  await expect(main).toHaveAttribute('data-pagination-loading', 'true')
  await page.evaluate(() =>
    window.dispatchEvent(new Event('resolve-pagination')),
  )
  await expect(main).toHaveAttribute('data-pagination-loading', 'false')
  await expect
    .poll(() => text.evaluate((el) => el.getBoundingClientRect().top))
    .toBeCloseTo(32, 0)
})

test('one click skips collapsed pages and retains the original work position', async ({
  page,
}) => {
  await page.goto('/?fixture=message-pagination')
  await expect(page.locator('main')).toHaveAttribute(
    'data-position-ready',
    'true',
  )
  const anchor = page.getByRole('button', { name: /^Read \d+ files$/ })
  await expect(anchor).toBeVisible()
  const top = await anchor.evaluate((el) =>
    Math.round(el.getBoundingClientRect().top),
  )
  await page
    .getByRole('button', { name: 'Load older messages', exact: true })
    .click()
  await expect(
    page.getByText('Older visible message', { exact: true }),
  ).toBeAttached()
  await expect(page.locator('main')).toHaveAttribute(
    'data-pagination-loading',
    'false',
  )
  await expect
    .poll(() =>
      anchor.evaluate((el) => Math.round(el.getBoundingClientRect().top)),
    )
    .toBe(top)
})

test('loads across collapsed groups and keeps the original reading position and tail', async ({
  page,
}) => {
  await page.goto('/?fixture=message-pagination&long')
  const anchor = page.locator('[data-work-anchor="call12:0"]')
  await expect(anchor).toBeVisible()
  const top = await anchor.evaluate((el) => el.getBoundingClientRect().top)
  const stopRecording = await recordPaginationFrames(
    page,
    '[data-work-anchor="call12:0"]',
  )
  await page
    .getByRole('button', { name: 'Load older messages', exact: true })
    .click()
  await expect(page.locator('main')).toHaveAttribute(
    'data-pagination-loading',
    'false',
  )
  const frames = await stopRecording()
  expect(frames.length).toBeGreaterThan(0)
  expect(
    frames.every(
      (frame) =>
        frame.visibleRows > 0 &&
        frame.top !== null &&
        Math.abs(frame.top - top) <= 1,
    ),
  ).toBe(true)
  await expect(
    page.getByRole('button', { name: 'Load newer messages' }),
  ).toHaveCount(0)
  expect(
    Number(await page.locator('main').getAttribute('data-window-requests')),
  ).toBeGreaterThan(4)
  await page.evaluate(() => window.scrollTo(0, 0))
  await expect(
    page.getByText('Older visible message', { exact: true }),
  ).toBeInViewport()
  await page.evaluate(() =>
    window.scrollTo(
      0,
      document.documentElement.scrollHeight - innerHeight * 1.5,
    ),
  )
  await expect(
    page.getByText('Existing visible message', { exact: true }),
  ).toBeInViewport()
})

test('cancels viewport compensation when the user interrupts a pending page', async ({
  page,
}) => {
  await page.goto('/?fixture=message-pagination&text&slow')
  const main = page.locator('main')
  await expect(main).toHaveAttribute('data-position-ready', 'true')
  await page
    .getByRole('button', { name: 'Load older messages', exact: true })
    .click()
  await expect(main).toHaveAttribute('data-window-requests', '2')
  await page.evaluate(() => {
    window.dispatchEvent(new WheelEvent('wheel', { deltaY: 80 }))
    window.scrollTo({ top: 80 })
  })
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(80)
  await page.evaluate(() =>
    window.dispatchEvent(new Event('resolve-pagination')),
  )
  await expect(main).toHaveAttribute('data-pagination-loading', 'false')
  await expect(main).toHaveAttribute('data-window-requests', '2')
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(80)
})

test('Home keeps control of the viewport while fetching the first message', async ({ page }) => {
  await page.goto('/?fixture=message-pagination&long&slow')
  const main = page.locator('main')
  await expect(main).toHaveAttribute('data-position-ready', 'true')
  await main.evaluate((element) => {
    element.tabIndex = -1
    element.focus({ preventScroll: true })
    window.scrollTo({ top: document.documentElement.scrollHeight })
  })
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(0)
  await page.keyboard.press('Home')
  await expect(main).toHaveAttribute('data-window-requests', '2')
  await page.keyboard.press('Home')
  const after = await page.evaluate(async () => {
    for (let frame = 0; frame < 8; frame++) {
      await new Promise(requestAnimationFrame)
    }
    window.scrollBy({ top: 120, behavior: 'instant' })
    return window.scrollY
  })
  await page.evaluate(() =>
    window.dispatchEvent(new Event('resolve-pagination'))
  )
  await expect(page.getByText('Older visible message')).toBeInViewport()
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(0)
  expect(after).toBe(0)
})

test('Page Up at the older edge continues across collapsed pages', async ({
  page,
}) => {
  await page.goto('/?fixture=message-pagination&long')
  const load = page.getByRole('button', {
    name: 'Load older messages',
    exact: true,
  })
  await load.press('PageUp')
  await expect(page.locator('main')).toHaveAttribute(
    'data-pagination-loading',
    'false',
  )
  expect(
    Number(await page.locator('main').getAttribute('data-window-requests')),
  ).toBeGreaterThan(4)
  await expect(
    page.getByRole('button', { name: 'Load newer messages' }),
  ).toHaveCount(0)
  await page.evaluate(() => window.scrollTo(0, 0))
  await expect(
    page.getByText('Older visible message', { exact: true }),
  ).toBeInViewport()
})

test('Page Down extends a historical window and keeps its older rows reachable', async ({
  page,
}) => {
  await page.goto('/?fixture=message-pagination&long&pagingNewer')
  await expect(page.locator('main')).toHaveAttribute(
    'data-position-ready',
    'true',
  )
  await page.evaluate(() =>
    window.dispatchEvent(new Event('anchor-pagination')),
  )
  const loadNewer = page.getByRole('button', {
    name: 'Load newer messages',
    exact: true,
  })
  await expect(loadNewer).toBeAttached()
  await page.evaluate(() =>
    window.scrollTo(0, document.documentElement.scrollHeight),
  )
  await expect(loadNewer).toBeInViewport()
  const before = await page.evaluate(() => window.scrollY)
  await loadNewer.press('PageDown')
  await expect
    .poll(() => page.evaluate(() => window.scrollY))
    .toBeGreaterThan(before)
  await expect(page.locator('main')).toHaveAttribute(
    'data-window-positioning',
    'false',
  )
  await page.evaluate(() => window.scrollTo(0, 0))
  await expect(page.locator('[data-row-key="h:m2"]')).toBeInViewport()
})

test('Load newer skips collapsed pages and holds the viewport with follow enabled', async ({
  page,
}) => {
  await page.goto('/?fixture=message-pagination&long&pagingNewer&slow')
  const main = page.locator('main')
  await expect(main).toHaveAttribute('data-position-ready', 'true')
  await page.evaluate(() =>
    window.dispatchEvent(new Event('anchor-pagination')),
  )
  await expect(main).toHaveAttribute('data-window-requests', '2')
  await page.evaluate(() =>
    window.dispatchEvent(new Event('resolve-pagination-page')),
  )
  const load = page.getByRole('button', { name: 'Load newer messages' })
  await expect(load).toBeAttached()
  await page.evaluate(() => {
    window.scrollTo(0, document.documentElement.scrollHeight)
    window.dispatchEvent(new WheelEvent('wheel', { deltaY: 80 }))
  })
  await expect
    .poll(() =>
      page.evaluate(() => {
        const bottom = document.documentElement.scrollHeight - innerHeight
        return bottom - scrollY
      }),
    )
    .toBeLessThanOrEqual(1)

  const selector = '[data-work-anchor="call9:0"]'
  const anchor = page.locator(selector)
  await expect(anchor).toBeInViewport()
  const top = await anchor.evaluate((el) => el.getBoundingClientRect().top)
  const stopRecording = await recordPaginationFrames(page, selector)
  // Use keyboard-style activation to avoid pointer events pausing follow first.
  await load.evaluate((el) => (el as HTMLButtonElement).click())
  await expect(load).toHaveAttribute('aria-busy', 'true')
  await expect(load).toBeDisabled()
  await expect(main).toHaveAttribute('data-window-requests', '3')
  await page.evaluate(() =>
    window.dispatchEvent(new Event('resolve-pagination-page')),
  )
  await expect(main).toHaveAttribute('data-window-requests', '4')
  await expect(load).toHaveAttribute('aria-busy', 'true')
  await page.evaluate(() =>
    window.dispatchEvent(new Event('resolve-pagination-page')),
  )
  await expect(main).toHaveAttribute('data-newer-loading', 'false')
  await expect(load).toHaveCount(0)
  const frames = await stopRecording()
  expect(frames.length).toBeGreaterThan(0)
  const maxShift = Math.max(
    ...frames.map((frame) =>
      frame.top === null ? Infinity : Math.abs(frame.top - top),
    ),
  )
  expect(maxShift).toBeLessThanOrEqual(1)

  // Programmatic movement near the new tail must leave follow paused.
  const movement = await page.evaluate(async () => {
    window.scrollTo(0, document.documentElement.scrollHeight - innerHeight - 60)
    const start = scrollY
    for (let frame = 0; frame < 6; frame++) {
      await new Promise(requestAnimationFrame)
    }
    return scrollY - start
  })
  expect(movement).toBe(0)
  await expect(page.getByText('Existing visible message')).toBeInViewport()
})

test('keeps the older button busy until deferred loading and continuation finish', async ({
  page,
}) => {
  await page.goto('/?fixture=message-pagination&slow')
  const load = page.getByRole('button', {
    name: 'Load older messages',
    exact: true,
  })
  await load.click()
  await expect(load).toBeDisabled()
  await expect(load).toHaveAttribute('aria-busy', 'true')
  await page.evaluate(() =>
    window.dispatchEvent(new Event('resolve-pagination')),
  )
  await expect(
    page.getByText('Older visible message', { exact: true }),
  ).toBeVisible()
  await expect(load).toHaveCount(0)
})
