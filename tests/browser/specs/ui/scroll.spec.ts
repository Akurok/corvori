import { expect, test } from '@playwright/test'

import { expectAnchoredExpansion } from '../../transcript-expansion'

test.beforeEach(async ({ page }) => {
  await page.goto('/?fixture=scroll')
})

test('explicit seek wins over following and stays at its anchor', async ({
  page,
}) => {
  await page.getByRole('button', { name: 'Seek 20', exact: true }).click()
  await expect
    .poll(() =>
      page
        .locator('[data-message-id="m20"]')
        .evaluate((el) => Math.round(el.getBoundingClientRect().top)),
    )
    .toBe(64)
  await page.getByRole('button', { name: 'Stream off' }).click()
  await expect
    .poll(() =>
      page
        .locator('[data-row-count]')
        .getAttribute('data-row-count')
        .then(Number),
    )
    .toBeGreaterThan(84)
  await expect
    .poll(() =>
      page
        .locator('[data-message-id="m20"]')
        .evaluate((el) => Math.round(el.getBoundingClientRect().top)),
    )
    .toBe(64)
})

test('wheel input cancels a pending seek and session changes discard it', async ({
  page,
}) => {
  await page.clock.install()
  await page.getByRole('button', { name: 'Seek delayed' }).click()
  await page.mouse.move(500, 350)
  await page.mouse.wheel(0, -500)
  await page.getByRole('button', { name: 'Switch session' }).click()
  await expect
    .poll(() => page.evaluate(() => Math.round(window.scrollY)))
    .toBe(0)
  await page.clock.fastForward(4500)
  await expect(page.locator('[data-row-count]')).toHaveAttribute(
    'data-row-count',
    '140',
  )
  expect(await page.evaluate(() => Math.round(window.scrollY))).toBe(0)
})

test('editing retains focus and position while streamed rows arrive', async ({
  page,
}) => {
  await page.getByRole('button', { name: 'Seek 20', exact: true }).click()
  await expect(page.locator('[data-message-id="m20"]')).toBeVisible()
  await page.getByRole('button', { name: 'Edit off' }).click()
  await page.getByRole('button', { name: 'Stream off' }).click()
  const editor = page.getByLabel('Edit message')
  await editor.fill('Kept draft')
  await expect
    .poll(() =>
      page
        .locator('[data-row-count]')
        .getAttribute('data-row-count')
        .then(Number),
    )
    .toBeGreaterThan(84)
  await expect(editor).toBeFocused()
  await expect(editor).toHaveValue('Kept draft')
  await expect
    .poll(() =>
      page
        .locator('[data-message-id="m20"]')
        .evaluate((el) => Math.round(el.getBoundingClientRect().top)),
    )
    .toBe(64)
})

test('bottom navigation follows streaming and accounts for dock growth', async ({
  page,
}) => {
  await page.getByRole('button', { name: 'Stream off' }).click()
  await page.getByRole('button', { name: 'Bottom', exact: true }).click()
  await page.getByRole('button', { name: 'Resize dock' }).click()
  await expect
    .poll(() =>
      page
        .locator('[data-row-count]')
        .getAttribute('data-row-count')
        .then(Number),
    )
    .toBeGreaterThan(88)
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          document.documentElement.scrollHeight -
          window.scrollY -
          window.innerHeight,
      ),
    )
    .toBeLessThan(200)
})

test('a collapsible grows upward while the transcript follows a stream', async ({
  page,
}) => {
  await page.goto('/?fixture=scroll&stream-details')
  await page.getByRole('button', { name: 'Stream off' }).click()

  const trigger = page.getByRole('button', { name: /Stream details/ })
  await expect(trigger).toBeInViewport()
  await expectAnchoredExpansion(trigger, 'bottom')
  await page
    .getByRole('button', { name: 'Append streamed rows' })
    .evaluate((button: HTMLButtonElement) => button.click())
  await expect(page.locator('[data-row-count]')).toHaveAttribute(
    'data-row-count',
    '88',
  )
  await expect
    .poll(() =>
      page.evaluate(
        () => document.documentElement.scrollHeight - scrollY - innerHeight,
      ),
    )
    .toBeLessThanOrEqual(1)
})

test('bottom navigation blocks competing corrections until following takes over', async ({
  page,
}) => {
  await page.getByRole('button', { name: 'Seek 20', exact: true }).click()
  await expect(page.locator('[data-message-id="m20"]')).toBeVisible()

  const samples = await page
    .getByRole('button', { name: 'Bottom', exact: true })
    .evaluate(
      (button) =>
        new Promise<Array<{ before: number; after: number }>>((resolve) => {
          const samples: Array<{ before: number; after: number }> = []
          const tick = () => {
            const before = window.scrollY
            window.scrollBy({ top: -120, behavior: 'instant' })
            document.scrollingElement!.scrollBy({
              top: -120,
              behavior: 'instant',
            })
            samples.push({ before, after: window.scrollY })
            if (samples.length < 8) requestAnimationFrame(tick)
            else resolve(samples)
          }
          // Register after the navigation's first settle frame has been queued.
          button.addEventListener('click', () => requestAnimationFrame(tick), {
            once: true,
          })
          ;(button as HTMLButtonElement).click()
        }),
    )

  expect(samples.every(({ before, after }) => before === after)).toBe(true)
  await page.mouse.move(500, 350)
  await page.mouse.wheel(0, -500)
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          document.documentElement.scrollHeight -
          window.scrollY -
          window.innerHeight,
      ),
    )
    .toBeGreaterThan(200)
})

test('top navigation supersedes a pending automatic plan reveal', async ({ page }) => {
  await page.goto('/?fixture=scroll&plan')
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(
    1000,
  )
  await page.getByRole('button', { name: 'Reveal plan' }).evaluate(
    async (button) => {
      ;(button as HTMLButtonElement).click()
      await new Promise(requestAnimationFrame)
      document.querySelector<HTMLButtonElement>('[data-jump-to-top]')!.click()
      const plan = document.querySelector<HTMLElement>('section')!
      for (let frame = 0; frame < 8; frame++) {
        plan.style.height = `${1600 + frame * 16}px`
        await new Promise(requestAnimationFrame)
      }
      // Let the pending reveal and any resulting smooth scroll run.
      for (let frame = 0; frame < 24; frame++) {
        await new Promise(requestAnimationFrame)
      }
    },
  )
  expect(await page.evaluate(() => window.scrollY)).toBe(0)
})

test('bottom navigation waits for delayed summaries and file lists without bouncing', async ({
  page,
}) => {
  await page.getByRole('button', { name: 'Seek 20', exact: true }).click()
  await expect(page.locator('[data-message-id="m20"]')).toBeVisible()
  await page.getByRole('button', { name: 'Delay changes', exact: true }).click()
  await page.clock.install()
  await page.getByRole('button', { name: 'Bottom', exact: true }).click()
  await expect(page.locator('[data-message-id="m79"]')).toBeAttached()
  await page.clock.fastForward(3000)
  await page
    .getByRole('button', { name: 'Resolve summaries', exact: true })
    .evaluate((button) => (button as HTMLButtonElement).click())
  await expect(page.locator('[data-message-id="m79"] section')).toHaveCount(1)
  await page.clock.fastForward(3000)

  const distances = await page
    .getByRole('button', { name: 'Resolve files', exact: true })
    .evaluate(
      (button) =>
        new Promise<number[]>((resolve) => {
          const distances: number[] = []
          const tick = () => {
            distances.push(
              document.documentElement.scrollHeight -
                window.scrollY -
                window.innerHeight,
            )
            if (distances.length < 8) requestAnimationFrame(tick)
            else resolve(distances)
          }
          button.addEventListener('click', () => requestAnimationFrame(tick), {
            once: true,
          })
          ;(button as HTMLButtonElement).click()
        }),
    )
  await expect(page.locator('[data-loaded-files]')).toHaveCount(2)
  expect(Math.max(...distances)).toBeLessThanOrEqual(1)
})

test('bottom navigation stays pinned while older rows are dropped and the window header returns', async ({
  page,
}) => {
  await page.goto('/?fixture=scroll&trim-window')
  await page.getByRole('button', { name: 'Top', exact: true }).click()
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(0)
  await page.getByRole('button', { name: 'Bottom', exact: true }).click()
  await expect(page.locator('[data-window-phase]')).toHaveAttribute(
    'data-window-phase',
    'loading',
  )
  await page.evaluate(async () => {
    for (let frame = 0; frame < 6; frame++)
      await new Promise(requestAnimationFrame)
  })
  const distances = await page
    .getByRole('button', { name: 'Resolve window', exact: true })
    .evaluate(
      (button) =>
        new Promise<number[]>((resolve) => {
          const distances: number[] = []
          const tick = () => {
            distances.push(
              document.documentElement.scrollHeight -
                window.scrollY -
                window.innerHeight,
            )
            if (distances.length < 12) requestAnimationFrame(tick)
            else resolve(distances)
          }
          button.addEventListener('click', () => requestAnimationFrame(tick), {
            once: true,
          })
          ;(button as HTMLButtonElement).click()
        }),
    )
  await expect(page.locator('[data-row-count]')).toHaveAttribute(
    'data-row-count',
    '20',
  )
  expect(Math.max(...distances)).toBeLessThanOrEqual(1)
})
