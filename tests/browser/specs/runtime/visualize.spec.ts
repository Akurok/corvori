import { expect, test } from '@playwright/test'

test('publishes an interactive graph inline and keeps selection as the reply grows', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 })
  await page.goto('/?fixture=visualize')
  await expect(page.getByText('Preparing visualization…')).toBeVisible()
  const frames = page.locator('iframe[title="Package imports"]')
  await expect(frames).toHaveCount(0)
  await page.getByRole('button', { name: 'Finish call' }).click()
  const graph = frames.first().contentFrame()
  const selection = graph.locator('output')
  await expect(selection).toHaveText('Client imports Core and Convex')
  const core = graph.getByRole('button', { name: 'Core' })
  await core.click()
  await expect(core).toHaveAttribute('aria-pressed', 'true')
  await expect(selection).toHaveText('Core references Convex types')
  await page.getByRole('button', { name: 'Append next result' }).click()
  await expect(frames).toHaveCount(2)
  await expect(frames.last().contentFrame().locator('output')).toHaveText(
    'Client imports Core and Convex',
  )
  await expect(selection).toHaveText('Core references Convex types')
  await graph.getByRole('button', { name: 'Client' }).press('Enter')
  await expect(core).toHaveAttribute('aria-pressed', 'false')
  await expect(selection).toHaveText('Client imports Core and Convex')
  const overflow = await selection.evaluate(() => {
    const root = document.documentElement
    return root.scrollWidth - root.clientWidth
  })
  expect(overflow).toBe(0)
  await core.click()
  await page.reload()
  await page.getByRole('button', { name: 'Finish call' }).click()
  await expect(selection).toHaveText('Client imports Core and Convex')
})

test('theme changes keep selection and reset only affects the chosen graph', async ({ page }) => {
  await page.goto('/?fixture=visualize')
  await page.getByRole('button', { name: 'Append next result' }).click()
  const frames = page.locator('iframe[title="Package imports"]')
  const first = frames.first().contentFrame()
  const second = frames.last().contentFrame()
  for (const graph of [first, second]) {
    await graph.getByRole('button', { name: 'Core' }).click()
  }

  await page.evaluate(() => document.documentElement.classList.add('dark'))
  await expect(first.locator('html')).toHaveCSS('color-scheme', 'dark')
  await expect(first.locator('output')).toHaveText('Core references Convex types')

  const reset = page.getByRole('button', { name: /Reset visualization/ })
  await reset.first().press('Enter')
  await expect(first.locator('output')).toHaveText('Client imports Core and Convex')
  await expect(second.locator('output')).toHaveText('Core references Convex types')
})

test('isolates the graph and applies its resource policy', async ({ page }) => {
  await page.goto('/?fixture=visualize')
  await page.getByRole('button', { name: 'Finish call' }).click()
  const frame = page.locator('iframe[title="Package imports"]')
  const output = frame.contentFrame().locator('output')
  await expect(output).toBeVisible()
  expect(await frame.evaluate(el => (el as HTMLIFrameElement).contentDocument)).toBeNull()
  const violation = await output.evaluate(() => new Promise<string>(resolve => {
    document.addEventListener('securitypolicyviolation',
      event => resolve(event.effectiveDirective), { once: true })
    const image = new Image()
    image.src = 'https://example.invalid/visualization-image.png'
  }))
  expect(violation).toBe('img-src')
})
