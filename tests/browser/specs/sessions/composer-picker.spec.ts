import { expect, type Locator, type Page, test } from '@playwright/test'

async function expectWrappingPush(page: Page, reasoning: Locator) {
  const auto = reasoning.getByRole('button', { name: 'Auto', exact: true })
  const none = reasoning.getByRole('button', { name: 'None', exact: true })
  const max = reasoning.getByRole('button', { name: 'Max', exact: true })
  const first = (await auto.boundingBox())!
  const neighbor = (await none.boundingBox())!
  const wrapped = (await max.boundingBox())!
  expect(neighbor.y).toBe(first.y)
  expect(wrapped.y).toBeGreaterThan(first.y)

  await page.mouse.move(first.x + first.width / 2, first.y + first.height / 2)
  await page.mouse.down()
  try {
    await expect.poll(async () => (await none.boundingBox())!.x).toBeGreaterThan(
      neighbor.x + 2,
    )
    expect((await none.boundingBox())!.y).toBe(neighbor.y)
    expect(await max.boundingBox()).toEqual(wrapped)
  } finally {
    await page.mouse.up()
  }
  await expect.poll(async () => (await none.boundingBox())!.x).toBeCloseTo(neighbor.x)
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
    await expect(trigger).toContainText('Inherited agent')
    await trigger.click()
    const agents = page.getByRole('region', { name: 'Agents', exact: true })
    const models = page.getByRole('region', { name: 'Models', exact: true })
    const browse = page.getByRole('button', { name: 'Browse models' })
    if (viewport.width === 320) {
      await expect(models).toHaveCount(0)
      await browse.click()
      await expect(models.getByRole('button', { name: 'Back to agents' })).toBeFocused()
      await expect(agents).toHaveCount(0)
    } else {
      await expect(agents).toBeVisible()
      await expect(models).toBeVisible()
      await expect(browse).toHaveCount(0)
      await expect(models.getByRole('button', { name: 'Back to agents' })).toHaveCount(0)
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

    await model.click()
    await expect(model).toHaveAttribute('aria-current', 'true')
    const reasoning = models.getByRole('group', { name: 'Reasoning', exact: true })
    const max = reasoning.getByRole('button', { name: 'Max', exact: true })
    await expect(max).toBeVisible()
    if (viewport.width === 320) {
      for (const button of await reasoning.getByRole('button').all()) {
        const { width, height } = (await button.boundingBox())!
        expect(width).toBeGreaterThanOrEqual(44)
        expect(height).toBeGreaterThanOrEqual(44)
      }
      await expectWrappingPush(page, reasoning)
    }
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

    const picker = page.locator('[aria-label="Composer picker"]')
    await picker.evaluate((element) => {
      element.style.transitionDuration = '2s'
    })
    await models.getByRole('button', { name: 'Close picker' }).click()
    await expect(picker).toHaveAttribute('data-ending-style', '')
    await expect(picker.locator('section[aria-label="Coding"]')).toContainText(
      'Tiered model',
    )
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
  await expect(trigger).toContainText('Inherited agent')
  await trigger.click()

  const browse = agents.getByRole('button', { name: 'Browse models' })
  const selected = agents.getByRole('button', { name: 'Inherited agent', exact: true })
  const unselected = agents.getByRole('button', { name: 'Model only agent', exact: true })
  const selectedLabel = (await selected.getByText('Inherited agent').boundingBox())!
  const unselectedLabel = (await unselected.getByText('Model only agent').boundingBox())!
  expect(selectedLabel.x).toBe(unselectedLabel.x)
  await browse.click()
  await expect(page.getByRole('button', { name: 'Back to agents' })).toBeFocused()
  const models = page.getByRole('region', { name: 'Models', exact: true })
  await models.getByRole('button', { name: 'Binary model', exact: true }).click()
  const reasoning = models.getByRole('group', { name: 'Reasoning', exact: true })
  const on = reasoning.getByRole('button', { name: 'On', exact: true })
  const off = reasoning.getByRole('button', { name: 'Off', exact: true })
  await expect(on).toHaveAttribute('aria-pressed', 'true')
  await off.click()
  await expect(off).toHaveAttribute('aria-pressed', 'true')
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
