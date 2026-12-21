import { expect, test } from '@playwright/test'

import { openMarkdownEditor, pasteExternalText } from './markdown-editor-fixtures'

test('the session plan keeps pasted blank lines after saving and reopening', async ({ page }) => {
  await page.goto('/?fixture=notes&id=notes&plan')
  await page.getByRole('button', { name: 'Inspect', exact: true }).click()
  const edit = page.getByRole('button', { name: 'Edit', exact: true })
  await edit.click()
  const editor = page.locator('.ProseMirror')
  await editor.click()
  await editor.press('ControlOrMeta+a')
  await pasteExternalText(editor, 'First step\n\nSecond step\n\n\n\nThird step')

  await expect(editor.locator('p:has(> br.ProseMirror-trailingBreak:only-child)'))
    .toHaveCount(4)
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(editor).toHaveCount(0)
  await edit.click()
  await expect(editor).toHaveText('First stepSecond stepThird step')
  await expect(editor.locator('p:has(> br.ProseMirror-trailingBreak:only-child)'))
    .toHaveCount(4)
})

const markdownTable = '| Name | Value |\n| --- | --- |\n| Alpha | 12 |'

test('the plain-text paste shortcut keeps clipboard text literal', async ({ browserName, context, page }) => {
  test.skip(browserName !== 'chromium', 'Uses Chromium clipboard permissions')
  await context.grantPermissions(['clipboard-read', 'clipboard-write'])
  const editor = await openMarkdownEditor(page, 'composer')
  await editor.focus()

  const lines = ['**literal**', '', '```js', '  run()', '```', 'https://example.test']
  await page.evaluate(async (text) => {
    await navigator.clipboard.write([new ClipboardItem({
      'text/plain': new Blob([text], { type: 'text/plain' }),
      'text/html': new Blob(['<strong>Rich clipboard text</strong>'], {
        type: 'text/html',
      }),
    })])
  }, lines.join('\n'))

  await editor.press('ControlOrMeta+Shift+V')

  await expect.poll(() => editor.locator('p').allTextContents()).toEqual(lines)
  await expect(editor.locator('strong, pre, a')).toHaveCount(0)
})

for (const tag of ['ul', 'ol']) {
  test(`pasting a quoted HTML ${tag} preserves formatting`, async ({ page }) => {
    const editor = await openMarkdownEditor(page, 'message')
    await editor.press('ControlOrMeta+a')
    const items = '<li><strong>Alpha</strong></li><li>Beta</li>'
    const quote = `<blockquote><${tag}>${items}</${tag}></blockquote>`
    await pasteExternalText(
      editor,
      'Intro\n\n\tAlpha\n\tBeta\n\nOutro',
      `<p>Intro</p>${quote}<p>Outro</p>`,
    )

    await expect(editor.locator(`blockquote > ${tag} > li`)).toHaveText(['Alpha', 'Beta'])
    await expect(editor.locator('li strong')).toHaveText('Alpha')
  })
}

test('pasting plain-text Markdown bullets creates a list', async ({ page }) => {
  const editor = await openMarkdownEditor(page, 'message')
  await editor.press('ControlOrMeta+a')
  await pasteExternalText(editor, '- **Alpha**\n- Beta')

  await expect(editor.locator('ul > li')).toHaveText(['Alpha', 'Beta'])
  await expect(editor.locator('li strong')).toHaveText('Alpha')
})

test('pasting an external Markdown table preserves it through saving and reopening', async ({ page }) => {
  const editor = await openMarkdownEditor(page, 'plan')
  await editor.click()
  await editor.press('ControlOrMeta+a')
  await pasteExternalText(editor,
    `Before the table\n\n${markdownTable}\n\nAfter the table`)

  await expect(editor.getByRole('columnheader', { name: 'Name' })).toBeVisible()
  await expect(editor.getByRole('cell', { name: 'Alpha' })).toBeVisible()
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(editor).toHaveCount(0)
  await page.getByRole('button', { name: 'Edit', exact: true }).click()
  await expect(editor.getByRole('cell', { name: '12' })).toBeVisible()
  await expect(editor.getByText('Before the table')).toBeVisible()
  await expect(editor.getByText('After the table')).toBeVisible()
})

test('pasting an external Markdown table keeps its source in the composer', async ({ page }) => {
  const editor = await openMarkdownEditor(page, 'composer')
  await editor.click()
  await pasteExternalText(editor, markdownTable)
  await expect(editor.locator('p')).toHaveText(markdownTable.split('\n'))
})

test('message editing parses Markdown when the external clipboard also contains HTML', async ({ page }) => {
  const editor = await openMarkdownEditor(page, 'message')
  await editor.press('ControlOrMeta+a')
  await pasteExternalText(editor, markdownTable, `<pre>${markdownTable}</pre>`)
  await expect(editor.getByRole('columnheader', { name: 'Value' })).toBeVisible()
  await expect(editor.getByRole('cell', { name: '12' })).toBeVisible()
  await editor.press('ControlOrMeta+s')
  await expect(page.getByLabel('Saved message markdown')).toHaveText(/\| Alpha \|\s*12/)
})
