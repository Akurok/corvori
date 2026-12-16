import { expect, test } from '@playwright/test'

import { openMarkdownEditor, readBlockCaret, setBlockCaret, setMarkdown } from './markdown-editor-fixtures'

for (const surface of ['composer', 'prompt', 'message'] as const) {
  test(`${surface} crosses populated and empty code blocks in both directions`, async ({ page }) => {
    const editor = await openMarkdownEditor(page, surface)
    for (const code of ['first', 'first\nsecond', '']) {
      const language = 'typescript'
      for (const below of ['', 'Below']) {
        const fence = '```'
        await setMarkdown(editor,
          `Above\n\n${fence}${language}\n${code}\n${fence}\n${
            below ? below : '\n'
          }\n\nEnd`)
        const block = editor.locator('pre > code')
        await expect(block).toHaveCount(1)
        await expect(block.locator('[contenteditable="false"]')).toHaveCount(0)
        await expect(editor.locator('.tiptap-code-gutter')).toHaveText(
          code.includes('\n') ? '1\n2' : '1',
        )

        await setBlockCaret(editor, 3)
        await page.keyboard.press('ArrowUp')
        const lastLine = code.lastIndexOf('\n') + 1
        await expect.poll(() => readBlockCaret(editor)).toMatchObject({
          block: 2,
          offset: lastLine,
        })
        if (lastLine) await page.keyboard.press('ArrowUp')
        await expect.poll(() => readBlockCaret(editor)).toMatchObject({
          block: 2,
          offset: 0,
        })
        await page.keyboard.press('ArrowUp')
        await expect.poll(() => readBlockCaret(editor)).toMatchObject({ block: 1 })
        await page.keyboard.press('ArrowUp')
        await expect.poll(() => readBlockCaret(editor)).toMatchObject({ block: 0 })
        await page.keyboard.press('ArrowDown')
        await page.keyboard.press('ArrowDown')
        await expect.poll(() => readBlockCaret(editor)).toMatchObject({
          block: 2,
          offset: 0,
        })
        if (lastLine) await page.keyboard.press('ArrowDown')
        await page.keyboard.press('ArrowDown')
        await expect.poll(() => readBlockCaret(editor)).toMatchObject({ block: 3 })
      }
    }
  })
}

test('the third backtick opens code and the header changes its stored language', async ({ page }) => {
  const editor = await openMarkdownEditor(page, 'message')
  await setMarkdown(editor, '')
  await expect(editor).toBeFocused()
  await page.keyboard.type('```')
  await expect(editor.locator('pre > code')).toBeVisible()
  await page.keyboard.type('print(1)')
  await editor.getByRole('combobox', { name: 'Code block language' }).selectOption(
    'python',
  )
  await editor.press('ControlOrMeta+s')
  await expect(page.getByLabel('Saved message markdown')).toHaveText(
    '```python\nprint(1)\n```',
  )
})

test('vertical navigation enters HTML and display math source', async ({ page }) => {
  const editor = await openMarkdownEditor(page, 'message')
  await setMarkdown(editor, 'Above\n\n<div>Hello</div>\n\n$$x^2$$\n\nBelow')
  await setBlockCaret(editor, 6)
  for (const block of [5, 4, 3, 2, 1, 0]) {
    await page.keyboard.press('ArrowUp')
    await expect.poll(() => readBlockCaret(editor)).toMatchObject({ block })
  }

  await expect(editor.locator('.math-preview')).toBeVisible()
  await setBlockCaret(editor, 4, 2)
  await expect(editor.getByText('$$x^2$$', { exact: true })).toBeVisible()
  await page.keyboard.press('Backspace')
  await expect.poll(() => readBlockCaret(editor)).toMatchObject({
    block: 4,
    text: '$x^2$$',
  })
})
