import { expect, test } from '@playwright/test'
import type { SourceFixtureWindow } from '~/tests/browser/inline-source-fixture'

test.beforeEach(async ({ page }) => {
  await page.goto('/?fixture=inline-source')
  await expect(page.getByRole('textbox', { name: 'Markdown editor' })).toBeVisible()
  await expect.poll(() => page.evaluate(() =>
    !!(window as SourceFixtureWindow).sourceFixtureEditor,
  )).toBe(true)
})

test('clicking nested text reveals editable source without content updates', async ({ page }) => {
  const editor = page.getByRole('textbox', { name: 'Markdown editor' })
  await expect(editor.locator('.md-source-delimiter')).toHaveCount(0)
  await editor.locator('em').click()
  await expect(editor.locator('.md-source-italic')).toHaveText('nested')
  await expect(editor.locator('.md-source-delimiter').first()).toBeVisible()
  await expect(page.getByLabel('Content updates')).toHaveText('0')
  await page.keyboard.type('X')
  await expect(page.getByLabel('Saved markdown')).toContainText('X')
  await page.getByRole('button', { name: 'Outside editor' }).click()
  await expect(editor.locator('.md-source-delimiter')).toHaveCount(0)
  await expect(editor.locator('em')).toContainText('X')
})

test('typing inside revealed bold and code preserves undo and redo across navigation', async ({ page }) => {
  const editor = page.getByRole('textbox', { name: 'Markdown editor' })
  const saved = page.getByLabel('Saved markdown')
  await page.evaluate(() => {
    const current = (window as SourceFixtureWindow).sourceFixtureEditor!
    current.chain().setContent('**bold** and `code`', { contentType: 'markdown' })
      .setMeta('addToHistory', false).run()
    current.view.focus()
    current.commands.setTextSelection(3)
  })
  await expect(editor.locator('.md-source-bold')).toHaveText('bold')
  await page.keyboard.type('X')
  await expect(saved).toHaveText('**boXld** and `code`')
  await editor.locator('code').click()
  await expect(editor.locator('.md-source-code')).toHaveText('code')
  await page.keyboard.press('ControlOrMeta+z')
  await expect(saved).toHaveText('**bold** and `code`')
  await page.getByRole('button', { name: 'Outside editor' }).click()
  await editor.locator('strong').click()
  await page.keyboard.press('ControlOrMeta+Shift+z')
  await expect(saved).toHaveText('**boXld** and `code`')
})

test('keyboard edits a heading level and removes an inline delimiter', async ({ page }) => {
  const editor = page.getByRole('textbox', { name: 'Markdown editor' })
  await page.evaluate(() => {
    const current = (window as SourceFixtureWindow).sourceFixtureEditor!
    current.commands.setContent('## Topic\n\n**word**', { contentType: 'markdown' })
    current.view.focus()
    current.commands.setTextSelection(2)
  })
  await expect(editor.locator('h2 .md-source-delimiter')).toHaveText('##')
  await editor.evaluate((element) => {
    const current = (element as HTMLElement & { editor: import('@tiptap/core').Editor }).editor
    current.commands.setTextSelection(2)
  })
  await page.keyboard.press('Backspace')
  await expect(editor.locator('h1')).toContainText('Topic')

  await editor.locator('strong').click()
  await expect(editor.locator('.md-source-bold')).toHaveText('word')
  await editor.evaluate((element) => {
    const current = (element as HTMLElement & { editor: import('@tiptap/core').Editor }).editor
    const end = current.state.selection.$head.end()
    current.commands.setTextSelection(end - 1)
  })
  await page.keyboard.press('Delete')
  await expect(page.getByLabel('Saved markdown')).toHaveText('# Topic\n\n**word*')
})

test('browser undo does not consume an edit when the caret only revealed source', async ({ page }) => {
  const editor = page.getByRole('textbox', { name: 'Markdown editor' })
  await editor.locator('em').click()
  await expect(editor.locator('.md-source-italic')).toBeVisible()
  await page.keyboard.press('ControlOrMeta+z')
  await expect(page.getByLabel('Content updates')).toHaveText('0')
})

test('Mod+Enter keeps a legacy hard break available explicitly', async ({ page }) => {
  const editor = page.getByRole('textbox', { name: 'Markdown editor' })
  await page.evaluate(() => {
    const current = (window as SourceFixtureWindow).sourceFixtureEditor!
    current.commands.setContent('a')
    current.commands.setTextSelection(2)
    current.view.focus()
  })
  await page.keyboard.press('ControlOrMeta+Enter')
  await page.keyboard.type('b')
  await expect(page.getByLabel('Saved markdown')).toHaveJSProperty('textContent', 'a\nb')
})
