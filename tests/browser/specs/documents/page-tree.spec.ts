import { expect, type Locator, type Page, test } from '@playwright/test'

test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 1453, height: 1082 })
  await page.goto('/?fixture=documents-workspace')
  await expect(page.getByPlaceholder('Search documents')).toBeVisible()
})

test('filters collapsed branches by title, alias and preview without losing expansion state', async ({ page }) => {
  const sidebar = page.locator('.doc-pages')
  const search = sidebar.getByRole('searchbox', { name: 'Search pages' })
  const chapter = sidebar.getByRole('link', { name: 'Chapter 3' })
  await sidebar.getByRole('button', { name: 'Collapse all pages' }).click()
  await expect(chapter).toBeHidden()
  await search.fill('CROSSING')
  await expect(chapter).toBeVisible()
  await expect(sidebar.getByRole('link', { name: 'The Glass Harbor' })).toBeVisible()
  await expect(sidebar.getByRole('link', { name: 'Chapter 2' })).toBeHidden()
  await search.fill('Chapter 3')
  await expect(chapter).toBeVisible()
  await search.fill('passport')
  await expect(sidebar.getByRole('link', { name: 'Personal TODO' })).toBeVisible()
  await expect(chapter).toBeHidden()
  await search.fill('unmatched')
  await expect(sidebar.getByText('No matching pages')).toBeVisible()
  await search.press('Escape')
  await expect(chapter).toBeHidden()
  await sidebar.getByRole('button', { name: 'Expand all pages' }).click()
  await chapter.click()
  await expect(page.getByLabel('Document title')).toHaveValue('The crossing')
  await page.getByRole('button', { name: 'Share', exact: true }).click()
  await expect(page.getByText('People with access')).toBeVisible()
  await expect(page.getByText('Copy new invite link')).toBeVisible()
})

async function drag(page: Page, source: Locator, target: Locator, fraction = 0.5) {
  const expected = await target.getAttribute('href') === null
    ? 'root'
    : fraction < 0.25
    ? 'before'
    : fraction > 0.75
    ? 'after'
    : 'inside'
  const a = (await source.boundingBox())!
  const b = (await target.boundingBox())!
  await page.mouse.move(a.x + 45, a.y + a.height / 2)
  await page.mouse.down()
  await page.mouse.move(a.x + 58, a.y + a.height / 2)
  await expect(page.getByText('Move to top level')).toBeVisible()
  await page.mouse.move(b.x + 50, b.y + b.height * fraction, { steps: 8 })
  await expect(page.locator('[data-page-drop]')).toHaveAttribute('data-page-drop',
    expected)
  await page.mouse.up()
}

test('reorders, nests and moves a page back to the root by dragging its title', async ({ page }) => {
  const sidebar = page.locator('.doc-pages')
  const link = (name: string) => sidebar.getByRole('link', { name, exact: true })
  const links = sidebar.getByRole('link')
  await sidebar.screenshot({
    path: test.info().outputPath('pages.png'),
    animations: 'disabled',
  })
  await drag(page, link('Chapter 3'), link('Chapter 1'), 0.1)
  await expect(links.nth(1)).toHaveAccessibleName('Chapter 3')
  await drag(page, link('Chapter 3'), link('Chapter 2'), 0.9)
  await expect(links.nth(3)).toHaveAccessibleName('Chapter 3')
  await drag(page, link('Japan trip'), link('Personal TODO'))
  await sidebar.getByRole('button', { name: 'Collapse Personal TODO' }).click()
  await expect(link('Japan trip')).toBeHidden()
  await sidebar.getByRole('button', { name: 'Expand Personal TODO' }).click()
  await drag(page, link('Japan trip'), sidebar.getByRole('heading', { name: 'Pages' }))
  await expect(links.last()).toHaveAccessibleName('Japan trip')
  await expect(page).toHaveURL(/\/documents$/)
})

test('moves pages by keyboard without navigating away', async ({ page }) => {
  const sidebar = page.locator('.doc-pages')
  const second = sidebar.getByRole('link', { name: 'Chapter 2' })
  await second.press('Alt+ArrowUp')
  await expect(sidebar.getByRole('link').nth(1)).toHaveAccessibleName('Chapter 2')
  await second.press('Alt+ArrowLeft')
  await expect(second).toBeFocused()
  await sidebar.getByRole('button', { name: 'Collapse The Glass Harbor' }).click()
  await expect(second).toBeVisible()
  await second.press('Alt+ArrowRight')
  await expect(sidebar.getByRole('button', { name: 'Collapse The Glass Harbor' }))
    .toBeVisible()
  await expect(sidebar.getByRole('link').nth(4)).toHaveAccessibleName('Chapter 2')
  await expect(second).toBeFocused()
  await expect(page).toHaveURL(/\/documents$/)
})

test('clears a search in the mobile drawer before closing it', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 800 })
  const sidebar = page.locator('.doc-pages')
  await expect(sidebar).toBeHidden()
  await page.getByLabel('Toggle pages').click()
  const search = sidebar.getByRole('searchbox', { name: 'Search pages' })
  await search.fill('passport')
  await search.press('Escape')
  await expect(search).toHaveValue('')
  await search.fill('chapter')
  await sidebar.getByRole('button', { name: 'Clear page search' }).click()
  await expect(search).toHaveValue('')
  await sidebar.getByRole('link', { name: 'Chapter 3' }).click()
  await expect(sidebar).toBeHidden()
  await expect(page.getByLabel('Document title')).toBeVisible()
})

test.describe('touch page organization', () => {
  test.use({ hasTouch: true })

  test('drags by the grip in the mobile page drawer', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 800 })
    const sidebar = page.locator('.doc-pages')
    await expect(sidebar).toBeHidden()
    await page.getByLabel('Toggle pages').tap()
    const grip = sidebar.getByRole('link', { name: 'Chapter 2' }).locator(
      '[data-page-grip]',
    )
    await expect(grip).toBeVisible()
    await sidebar.evaluate(el =>
      Promise.allSettled(el.getAnimations().map(a => a.finished))
    )
    const source = (await grip.boundingBox())!
    const target = (await sidebar.getByRole('link', { name: 'Chapter 1' }).boundingBox())!
    const pointer = {
      pointerType: 'touch',
      pointerId: 7,
      button: 0,
      isPrimary: true,
      clientX: source.x + 10,
      clientY: source.y + 10,
    }
    await grip.dispatchEvent('pointerdown', pointer)
    await grip.dispatchEvent('pointermove', { ...pointer, clientY: pointer.clientY - 12 })
    await expect(page.getByText('Move to top level')).toBeVisible()
    const destination = { ...pointer, clientY: target.y + 5 }
    await grip.dispatchEvent('pointermove', destination)
    await expect(sidebar.locator('[data-page-drop="before"]')).toBeVisible()
    await grip.dispatchEvent('pointerup', destination)
    await expect(sidebar.getByRole('link').nth(1)).toHaveAccessibleName('Chapter 2')
  })
})
