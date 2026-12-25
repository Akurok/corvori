import { expect, test } from '@playwright/test'

const right = { button: 'right', position: { x: 42, y: 12 } } as const
const passage = 'She was very surprised to see him there.'

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    let text = ''
    Object.defineProperty(navigator, 'clipboard', {
      value: {
        writeText: async (value: string) => {
          text = value
        },
        readText: async () => text,
      },
    })
  })
  await page.goto('/?fixture=documents-workspace&fresh')
  await expect(page.getByLabel('Document body')).toContainText('The ferry')
})

test('right-click keeps the selected passage for Copy and inline Reword', async ({ page }) => {
  const body = page.getByLabel('Document body')
  const paragraph = body.locator('p').nth(1)
  await paragraph.selectText()
  const bubble = page.getByRole('button', { name: 'Reword', exact: true })
  await expect(bubble).toBeVisible()
  await paragraph.click(right)
  const menu = page.getByRole('menu')
  await expect(menu.getByRole('menuitem', { name: 'Reword' })).toBeVisible()
  await expect(bubble).toBeHidden()
  await menu.getByRole('menuitem', { name: 'Copy', exact: true }).click()
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(passage)
  await paragraph.click(right)
  await menu.getByRole('menuitem', { name: 'Reword' }).click()
  await body.getByLabel('Writing instructions').press('Enter')
  await expect(page.locator('body')).toHaveAttribute('data-selection', passage)
  const preview = body.getByLabel('Writing preview')
  await expect(preview).toHaveText('Mara froze')
  await preview.click({ button: 'right' })
  await expect(menu.getByRole('menuitem', { name: 'Copy Suggestion' })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(menu).toBeHidden()
  await expect(preview).toBeVisible()
})

test('targets the clicked block, preserves its link and undoes deletion', async ({ page }) => {
  const body = page.getByLabel('Document body')
  const paragraphs = body.locator('p')
  const paragraph = paragraphs.nth(1)
  await paragraphs.first().selectText()
  await paragraph.click(right)
  const menu = page.getByRole('menu')
  await expect(menu.getByRole('menuitem', { name: 'Continue' })).toBeVisible()
  await menu.screenshot({
    path: test.info().outputPath('block-menu.png'),
    animations: 'disabled',
  })
  await menu.getByRole('menuitem', { name: 'Copy Block Link' }).click()
  const copy = () => page.evaluate(() => navigator.clipboard.readText())
  expect(await copy()).toContain('/documents/3#draft-block-1')
  await paragraphs.first().click()
  await paragraph.hover()
  await page.getByLabel('Drag block').click({ button: 'right' })
  await menu.getByRole('menuitem', { name: 'Copy Block', exact: true }).click()
  expect((await copy()).trim()).toBe(passage)
  await paragraph.click(right)
  await menu.getByRole('menuitem', { name: 'Duplicate Block' }).click()
  await expect(paragraphs).toHaveCount(6)
  await expect(paragraphs.nth(2)).toHaveText(passage)
  await paragraphs.nth(2).click(right)
  await menu.getByRole('menuitem', { name: 'Copy Block Link' }).click()
  expect(await copy()).not.toContain('draft-block-1')
  await paragraph.click(right)
  await menu.getByRole('menuitem', { name: 'Delete Block' }).click()
  await expect(paragraphs).toHaveCount(5)
  await page.keyboard.press('ControlOrMeta+z')
  await expect(paragraphs).toHaveCount(6)
  await expect(paragraph).toHaveText(passage)
})

test('leaves Shift right-click to the browser and continues at the click', async ({ page }) => {
  const body = page.getByLabel('Document body')
  const paragraph = body.locator('p').nth(2)
  await paragraph.click({ ...right, modifiers: ['Shift'] })
  await expect(page.getByRole('menu')).toHaveCount(0)
  // The browser may have selected a word during the native gesture.
  await body.locator('p').first().click()
  await paragraph.click(right)
  await page.getByRole('menuitem', { name: 'Continue' }).click()
  await expect(body.getByLabel('Writing preview')).toHaveText('Mara froze')
  const args = await page.evaluate(() => JSON.parse(document.body.dataset.writingArgs!))
  expect(args.from.uid).toBe('draft-block-2')
  expect(args.from.offset).toBeGreaterThan(1)
  expect(args.to).toEqual(args.from)
  await page.evaluate(() => window.dispatchEvent(new Event('finish-writing')))
  await body.getByText('Accept · Tab').hover()
  await page.keyboard.press('Tab')
  await expect(paragraph).toContainText('Mara froze at the sight of him.')
})
