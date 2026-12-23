import { expect, type Locator, type Page, test } from '@playwright/test'

async function expectButtonPush(
  page: Page,
  button: Locator,
  next: Locator,
  wrapped?: Locator,
) {
  const first = (await button.boundingBox())!
  const neighbor = (await next.boundingBox())!
  const nextRow = await wrapped?.boundingBox()
  expect(neighbor.y).toBe(first.y)
  if (nextRow) expect(nextRow.y).toBeGreaterThan(first.y)

  await page.mouse.move(first.x + first.width / 2, first.y + first.height / 2)
  await page.mouse.down()
  try {
    await expect.poll(async () => (await next.boundingBox())!.x).toBeGreaterThan(
      neighbor.x + 5,
    )
    const pushed = (await next.boundingBox())!
    expect(pushed.y).toBe(neighbor.y)
    expect(pushed.width).toBeCloseTo(neighbor.width)
    if (wrapped) expect(await wrapped.boundingBox()).toEqual(nextRow)
  } finally {
    await page.mouse.up()
  }
  await expect.poll(async () => (await next.boundingBox())!.x).toBeCloseTo(neighbor.x)
}

async function switchByDrag(page: Page, from: Locator, to: Locator) {
  const start = (await from.boundingBox())!
  const end = (await to.boundingBox())!
  const y = start.y + start.height / 2
  const startX = start.x + start.width / 2
  const endX = end.x + end.width / 2

  await page.mouse.move(startX, y)
  await page.mouse.down()
  try {
    await page.mouse.move(endX, y, { steps: 5 })
    await expect(to).toHaveAttribute('aria-selected', 'true')
    await page.mouse.move(startX, y, { steps: 5 })
    await expect(from).toHaveAttribute('aria-selected', 'true')
    await page.mouse.move(endX, y, { steps: 5 })
    await expect(to).toHaveAttribute('aria-selected', 'true')
  } finally {
    await page.mouse.up()
  }
  await expect(to).toBeFocused()
}

for (const viewport of [{ width: 320, height: 740 }, { width: 1024, height: 820 }]) {
  test(`browses and organizes models at ${viewport.width}px`, async ({ page }) => {
    await page.setViewportSize(viewport)
    await page.goto('/?fixture=provider-connections&agentOverrides')
    const trigger = page.getByRole('button', { name: 'Select agent', exact: true })
    await trigger.click()
    await page.getByRole('button', { name: 'Inherited agent', exact: true }).click()
    const picker = page.locator('[aria-label="Composer picker"]')
    await expect(picker.getByRole('group', { name: 'Current selection' }))
      .toContainText('Inherited agent')
    const agents = page.getByRole('region', { name: 'Agents', exact: true })
    const models = page.getByRole('region', { name: 'Models', exact: true })
    const browse = page.getByRole('button', { name: /^Show models:/ })
    if (viewport.width === 320) {
      await expect(models).toHaveCount(0)
      await browse.click()
      await expect(browse).toBeFocused()
      await expect(agents).toHaveCount(0)
    } else {
      await expect(agents).toBeVisible()
      await expect(models).toBeVisible()
      await expect(browse).toHaveCount(0)
    }
    const search = models.getByRole('searchbox', { name: 'Search models' })
    await search.fill('tiered')
    const results = page.getByRole('group', { name: 'Model results' })
    const model = results.getByRole('button', { name: 'Tiered model', exact: true })
    await expect(model).toBeVisible()
    await expect(model).not.toContainText('Personal API')
    await expect(results.getByRole('button', { name: 'Binary model', exact: true }))
      .toHaveCount(0)

    await results.getByRole('button', { name: 'Pin Tiered model' }).click()
    const pinned = results.getByRole('region', { name: 'Pinned', exact: true })
    await expect(pinned.getByRole('button', { name: 'Tiered model', exact: true }))
      .toContainText('Personal API')
    const category = results.getByRole('button', {
      name: 'Change category for Tiered model',
    })
    const categorySearch = page.getByRole('combobox', {
      name: 'Search or create categories',
    })
    await category.click()
    await categorySearch.fill('Coding')
    await page.getByRole('button', { name: 'Create Coding', exact: true }).click()
    await expect(categorySearch).toBeHidden()
    await category.click()
    await categorySearch.fill('Cod')
    await expect(page.getByRole('option', { name: 'Coding', exact: true })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Create Cod', exact: true }))
      .toBeVisible()
    await categorySearch.fill('cODING')
    await expect(page.getByRole('button', { name: /^Create / })).toBeHidden()
    await categorySearch.press('Escape')
    await expect(pinned.getByRole('button', { name: 'Tiered model', exact: true }))
      .not.toContainText('Coding')

    const providers = models.getByRole('tab', { name: 'Provider', exact: true })
    const custom = models.getByRole('tab', { name: 'My categories', exact: true })
    if (viewport.width === 1024) await switchByDrag(page, providers, custom)
    else await custom.click()
    await expect(pinned.getByRole('button', { name: 'Tiered model', exact: true }))
      .toBeVisible()
    await expect(results.getByRole('region', { name: 'Coding', exact: true }))
      .toHaveCount(0)
    await results.getByRole('button', { name: 'Unpin Tiered model' }).click()
    await expect(
      results.getByRole('region', { name: 'Coding', exact: true }).getByRole('button', {
        name: 'Tiered model',
        exact: true,
      }),
    ).toContainText('Personal API')
    await providers.click()
    await expect(
      results.getByRole('region', { name: 'Personal API' }).getByRole('button', {
        name: 'Tiered model',
        exact: true,
      }),
    ).toContainText('Coding')
    await expect(model).not.toContainText('Personal API')

    await model.click()
    await expect(model).toHaveAttribute('aria-current', 'true')
    const reasoning = picker.getByRole('group', { name: 'Reasoning', exact: true })
    const max = reasoning.getByRole('button', { name: 'Max', exact: true })
    await expect(max).toBeVisible()
    if (viewport.width === 320) {
      for (const button of await reasoning.getByRole('button').all()) {
        const { width, height } = (await button.boundingBox())!
        expect(width).toBeGreaterThanOrEqual(44)
        expect(height).toBeGreaterThanOrEqual(44)
      }
    }
    const auto = reasoning.getByRole('button', { name: 'Auto', exact: true })
    const none = reasoning.getByRole('button', { name: 'None', exact: true })
    const icon = picker.getByTitle('Reasoning', { exact: true })
    expect((await icon.boundingBox())!.y).toBe((await auto.boundingBox())!.y)
    await expectButtonPush(page, auto, none, viewport.width === 320 ? max : undefined)
    await max.click()
    await expect(max).toHaveAttribute('aria-pressed', 'true')

    await expect(search).toHaveValue('tiered')
    if (viewport.width === 320) {
      await page.keyboard.press('Escape')
      await expect(browse).toBeFocused()
      await expect(browse).toContainText('Tiered model')
      await browse.click()
      await expect(search).toHaveValue('tiered')
    } else {
      const agentSearch = agents.getByRole('searchbox', { name: 'Search agents' })
      expect((await agentSearch.boundingBox())!.y).toBe((await search.boundingBox())!.y)
    }

    await picker.evaluate((element) => {
      element.style.transitionDuration = '2s'
    })
    await page.mouse.click(1, 1)
    await expect(picker).toHaveAttribute('data-ending-style', '')
    const closingModels = picker.locator('section[aria-label="Personal API"]')
    await expect(closingModels).toContainText('Tiered model')
    await expect(closingModels).toContainText('Coding')
    await picker.evaluate((element) => {
      for (const animation of element.getAnimations()) animation.finish()
    })
    await expect(picker).toHaveCount(0)
  })
}

test('organizes agents and uses binary reasoning buttons with reduced motion', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 740 })
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.goto('/?fixture=provider-connections&agentOverrides')
  const trigger = page.getByRole('button', { name: 'Select agent', exact: true })
  await trigger.click()
  const agents = page.getByRole('region', { name: 'Agents', exact: true })
  const scope = agents.getByRole('tablist', { name: 'Agent scope' })
  await expect(scope.getByRole('tab', { name: 'All agents' })).toBeDisabled()
  await expect(scope.getByRole('tab', { name: 'In this chat' })).toBeDisabled()
  const category = agents.getByRole('button', {
    name: 'Change category for Inherited agent',
  })
  await category.click()
  const categorySearch = page.getByRole('combobox', {
    name: 'Search or create categories',
  })
  await categorySearch.fill('Review')
  await categorySearch.press('Enter')
  const review = agents.getByRole('region', { name: 'Review', exact: true })
  await expect(review.getByRole('button', { name: 'Inherited agent', exact: true }))
    .toBeVisible()
  await category.click()
  const categories = page.getByRole('listbox', { name: 'Categories' })
  await categories.getByRole('button', { name: 'Manage Review' }).click()
  await page.getByRole('menuitem', { name: 'Rename category' }).click()
  await agents.getByRole('textbox', { name: 'New category name' }).fill('Code review')
  await agents.getByRole('button', { name: 'Save category' }).click()
  await expect(categorySearch).toBeHidden()
  await agents.getByRole('button', { name: 'Change category for Model only agent' })
    .click()
  await categorySearch.fill('code review')
  await categorySearch.press('Enter')
  const renamed = agents.getByRole('region', { name: 'Code review', exact: true })
  await expect(renamed.getByRole('button', { name: 'Model only agent', exact: true }))
    .toBeVisible()
  await renamed.getByRole('button', { name: 'Pin Inherited agent' }).click()
  const pinned = agents.getByRole('region', { name: 'Pinned', exact: true })
  await pinned.getByRole('button', { name: 'Inherited agent', exact: true }).click()
  await expect(page.getByRole('group', { name: 'Current selection' }))
    .toContainText('Inherited agent')

  const browse = page.getByRole('button', { name: /^Show models:/ })
  const selected = agents.getByRole('button', { name: 'Inherited agent', exact: true })
  const unselected = agents.getByRole('button', { name: 'Model only agent', exact: true })
  const selectedLabel = (await selected.getByText('Inherited agent').boundingBox())!
  const unselectedLabel = (await unselected.getByText('Model only agent').boundingBox())!
  expect(selectedLabel.x).toBe(unselectedLabel.x)
  await browse.click()
  await expect(browse).toBeFocused()
  const models = page.getByRole('region', { name: 'Models', exact: true })
  await models.getByRole('button', { name: 'Binary model', exact: true }).click()
  const reasoning = page.getByRole('group', { name: 'Reasoning', exact: true })
  const on = reasoning.getByRole('button', { name: 'On', exact: true })
  const off = reasoning.getByRole('button', { name: 'Off', exact: true })
  await expect(on).toHaveAttribute('aria-pressed', 'true')
  for (const button of [on, off]) {
    const { width, height } = (await button.boundingBox())!
    expect(width).toBeGreaterThan(100)
    expect(height).toBeGreaterThanOrEqual(44)
  }
  await off.click()
  await expect(off).toHaveAttribute('aria-pressed', 'true')
})

test('wide binary effort buttons push their neighbors on press', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 740 })
  await page.goto('/?fixture=provider-connections&agentOverrides')
  await page.getByRole('button', { name: 'Select agent', exact: true }).click()
  await page.getByRole('button', { name: 'Inherited agent', exact: true }).click()
  await page.getByRole('button', { name: /^Show models:/ }).click()
  await page.getByRole('button', { name: 'Binary model', exact: true }).click()

  const reasoning = page.getByRole('group', { name: 'Reasoning', exact: true })
  const on = reasoning.getByRole('button', { name: 'On', exact: true })
  const off = reasoning.getByRole('button', { name: 'Off', exact: true })
  await expect(on).toHaveAttribute('aria-pressed', 'true')
  await expectButtonPush(page, on, off)
})

test('updates session effort before saving and rolls back a rejected change', async ({ page }) => {
  await page.goto(
    '/?fixture=provider-connections&agentOverrides&id=picker-session&rejectEffortSave',
  )
  await page.getByRole('button', { name: 'Select agent', exact: true }).click()
  const reasoning = page.getByRole('group', { name: 'Reasoning', exact: true })
  const low = reasoning.getByRole('button', { name: 'Low', exact: true })
  const high = reasoning.getByRole('button', { name: 'High', exact: true })
  const max = reasoning.getByRole('button', { name: 'Max', exact: true })
  await expect(low).toHaveAttribute('aria-pressed', 'true')

  await high.click()
  await expect(high).toHaveAttribute('aria-pressed', 'true')
  await max.click()
  await expect(max).toHaveAttribute('aria-pressed', 'true')

  await page.evaluate(() => window.dispatchEvent(new Event('reject-effort-save')))
  await expect(low).toHaveAttribute('aria-pressed', 'true')
})

test('agent category creation follows the profile settings draft', async ({ page }) => {
  const errors: Error[] = []
  page.on('pageerror', (error) => errors.push(error))
  await page.goto('/?fixture=provider-connections&agentOverrides&agentProfile')
  const category = page.getByRole('combobox', { name: 'Category', exact: true })
  await expect(category).toHaveText('Uncategorized')
  const search = page.getByRole('combobox', { name: 'Search or create categories' })
  const dirty = page.getByLabel('Agent settings draft dirty')
  async function stageCategory() {
    await category.click()
    await search.fill('Review')
    await search.press('Enter')
    await expect(category).toHaveText('Review')
    await expect(dirty).toHaveText('true')
  }

  await stageCategory()
  await page.getByRole('button', { name: 'Discard agent settings' }).click()
  await expect(category).toHaveText('Uncategorized')
  await expect(dirty).toHaveText('false')
  await stageCategory()
  await page.getByRole('button', { name: 'Save agent settings' }).click()
  await expect(dirty).toHaveText('false')

  await page.getByRole('button', { name: 'Select agent', exact: true }).click()
  const review = page.getByRole('region', { name: 'Review', exact: true })
  await expect(review.getByRole('button', { name: 'Inherited agent', exact: true }))
    .toBeVisible()
  expect(errors).toEqual([])
})

test('subscribes before opening and waits for category preferences', async ({ page }) => {
  await page.goto('/?fixture=provider-connections&agentOverrides&holdPickerCategories')
  await expect(page.locator('html')).toHaveAttribute('data-picker-categories-subscribed',
    'true')
  await page.getByRole('button', { name: 'Select agent', exact: true }).click()

  const agents = page.getByRole('group', { name: 'Agent results' })
  const models = page.getByRole('group', { name: 'Model results' })
  await expect(agents.getByRole('status')).toHaveText('Loading agents…')
  await expect(models.getByRole('status')).toHaveText('Loading models…')
  await expect(agents.getByRole('region', { name: 'Uncategorized' })).toHaveCount(0)
  await expect(models.getByRole('region', { name: 'Personal API' })).toHaveCount(0)

  await page.evaluate(() => window.dispatchEvent(new Event('release-picker-categories')))
  await expect(agents.getByRole('region', { name: 'Coding' })).toContainText(
    'Inherited agent',
  )
  await expect(models.getByRole('region', { name: 'Pinned' })).toContainText(
    'Tiered model',
  )
})

test('preserves both lists across desktop layouts and the mobile breakpoint', async ({ page }) => {
  await page.goto('/?fixture=provider-connections&agentOverrides&longPickerCatalog')
  const trigger = page.getByRole('button', { name: 'Select agent', exact: true })
  await trigger.click()

  const picker = page.getByRole('dialog', { name: 'Composer picker' })
  const selection = picker.getByRole('group', { name: 'Current selection' })
  const agents = picker.getByRole('region', { name: 'Agents', exact: true })
  const models = picker.getByRole('region', { name: 'Models', exact: true })
  const agentSearch = agents.getByRole('searchbox', { name: 'Search agents' })
  const modelSearch = models.getByRole('searchbox', { name: 'Search models' })
  const results = models.getByRole('group', { name: 'Model results' })
  const footer = picker.locator('footer')

  const claude = models.getByRole('button', { name: 'Claude Sonnet 4', exact: true })
  await expect(claude).toBeInViewport()
  expect(await results.locator('[data-picker-choice]').count()).toBeLessThan(30)
  await expect(claude.locator('svg[data-model-brand="anthropic"]')).toHaveCount(1)
  await expect(selection.locator('svg[data-model-brand="anthropic"]')).toHaveCount(1)
  await expect(selection).toContainText('OpenRouter')
  for (const [label, brand] of [
    ['Nemotron 3 Ultra', 'nvidia'],
    ['GLM-5.1', 'zai'],
    ['MiniMax M2.7', 'minimax'],
  ]) {
    const row = results.getByRole('button', { name: label, exact: true })
    await expect(row.locator(`[data-model-brand="${brand}"]`)).toHaveCount(1)
  }
  for (const label of ['Gemma 4', 'Gemini 3.1 Pro']) {
    const row = results.getByRole('button', { name: label, exact: true })
    const icon = row.locator('img[data-model-brand="gemini"]')
    const imageWidth = () =>
      icon.evaluate((image: HTMLImageElement) => image.naturalWidth)
    await expect.poll(imageWidth).toBeGreaterThan(0)
  }

  const thumb = results.locator('[data-slot="overlay-scrollbar-thumb"]')
  await thumb.hover()
  const start = (await thumb.boundingBox())!
  const scrollTop = await results.evaluate((list) => list.scrollTop)
  await page.mouse.down()
  try {
    await page.mouse.move(start.x + start.width / 2, start.y - 40, { steps: 4 })
    await expect.poll(() => results.evaluate((list) => list.scrollTop)).toBeLessThan(
      scrollTop,
    )
  } finally {
    await page.mouse.up()
  }

  await agentSearch.fill('Inherited')
  await modelSearch.fill('test')
  await expect(claude).toHaveCount(0)
  await expect(selection).toContainText('Claude Sonnet 4')
  await results.evaluate((list) => {
    list.scrollTop = 320
  })
  const width = (await picker.boundingBox())!.width
  await footer.getByRole('button', { name: 'Collapse to one panel' }).click()
  await expect(models).toHaveCount(0)
  expect((await picker.boundingBox())!.width).toBeLessThan(width)

  const browse = picker.getByRole('button', { name: /^Show models:/ })
  await browse.click()
  await expect(agents).toHaveCount(0)
  await expect(modelSearch).toHaveValue('test')
  await expect.poll(() => results.evaluate((list) => list.scrollTop)).toBe(320)

  await page.setViewportSize({ width: 700, height: 820 })
  await expect(picker).toHaveAttribute('data-slot', 'sheet-content')
  await expect(modelSearch).toHaveValue('test')
  await expect.poll(() => results.evaluate((list) => list.scrollTop)).toBe(320)
  await page.setViewportSize({ width: 1024, height: 820 })
  await expect(picker).toHaveAttribute('data-slot', 'popover-content')

  await footer.getByRole('button', { name: 'Expand to two panels' }).click()
  await expect(agentSearch).toHaveValue('Inherited')
  await expect(modelSearch).toHaveValue('test')
  await expect.poll(() => results.evaluate((list) => list.scrollTop)).toBe(320)

  await footer.getByRole('button', { name: 'Collapse to one panel' }).click()
  await page.keyboard.press('Escape')
  await expect(agents).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(picker).toHaveCount(0)
  await trigger.click()
  await expect(footer.getByRole('button', { name: 'Expand to two panels' })).toBeVisible()
  await expect(agents).toBeVisible()
  await expect(models).toHaveCount(0)
})

test('links and deselects an agent without dismissing the picker', async ({ page }) => {
  await page.goto('/?fixture=provider-connections&agentOverrides&id=picker-session')
  await page.getByRole('button', { name: 'Select agent', exact: true }).click()
  const selection = page.getByRole('group', { name: 'Current selection' })
  await page.getByRole('tab', { name: 'All agents' }).click()

  const row = page.getByRole('button', { name: 'Model only agent', exact: true })
  await row.click()
  await expect(selection).toContainText('Model only agent')
  await expect(row).toHaveAttribute('aria-current', 'true')
  await expect(selection.getByTitle('Model (Overridden)')).toBeVisible()
  await row.click()
  await expect(selection).toContainText('No agent selected')
  await expect(row).not.toHaveAttribute('aria-current', 'true')
})

test('keeps the active choice visible after a rejected selection', async ({ page }) => {
  await page.goto('/?fixture=provider-connections&agentOverrides&rejectAgentSelection')
  await page.getByRole('button', { name: 'Select agent', exact: true }).click()
  const replacement = page.getByRole('button', { name: 'Model only agent', exact: true })
  const model = page.getByRole('button', { name: 'Tiered model', exact: true })
  const reasoning = page.getByRole('group', { name: 'Reasoning' })
    .getByRole('button', { name: 'High', exact: true })
  await expect(model).toBeEnabled()
  await expect(reasoning).toBeEnabled()
  await replacement.click()
  await expect(page.locator('html')).toHaveAttribute('data-picker-selection-pending',
    'true')
  await expect(model).toBeDisabled()
  await expect(reasoning).toBeDisabled()

  await page.evaluate(() => window.dispatchEvent(new Event('reject-agent-selection')))
  await expect(page.getByText('Fixture agent selection rejected', { exact: true }))
    .toBeVisible()
  const selection = page.getByRole('group', { name: 'Current selection' })
  await expect(selection).toContainText('Inherited agent')
  await expect(selection).toContainText('Same model')
  await expect(model).toBeEnabled()
  await expect(reasoning).toBeEnabled()
})

test('reveals mouse row actions on hover, focus, and while the menu is open', async ({ page }) => {
  await page.goto('/?fixture=provider-connections&agentOverrides')
  await page.getByRole('button', { name: 'Select agent', exact: true }).click()
  const agent = page.getByRole('button', { name: 'Inherited agent', exact: true })
  const category = page.getByRole('button', {
    name: 'Change category for Inherited agent',
  })
  const actions = page.locator('.composer-picker-row-actions').filter({ has: category })
  await page.mouse.move(0, 0)
  await expect(actions).toHaveCSS('opacity', '0')
  await agent.hover()
  await expect(actions).toHaveCSS('opacity', '1')
  await page.mouse.move(0, 0)
  await category.focus()
  await expect(actions).toHaveCSS('opacity', '1')
  await category.press('Enter')
  await expect(page.getByRole('combobox', { name: 'Search or create categories' }))
    .toBeFocused()
  await expect(actions).toHaveCSS('opacity', '1')
})

test.describe('touch input on a wide viewport', () => {
  test.use({ hasTouch: true, viewport: { width: 1024, height: 820 } })

  test('shows both row actions without hover or focus', async ({ page }) => {
    await page.goto('/?fixture=provider-connections&agentOverrides')
    await page.getByRole('button', { name: 'Select agent', exact: true }).tap()
    const category = page.getByRole('button', {
      name: 'Change category for Inherited agent',
    })
    const actions = page.locator('.composer-picker-row-actions').filter({ has: category })
    await expect(actions).toHaveCSS('opacity', '1')
    await expect(actions.getByRole('button', { name: 'Pin Inherited agent' }))
      .toBeEnabled()
  })
})
