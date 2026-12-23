import { expect, test } from '@playwright/test'

import { openMarkdownEditor, readBlockCaret, setBlockCaret, setMarkdown } from './markdown-editor-fixtures'

test('fenced code line numbers align with the code rows', async ({ page }) => {
  const editor = await openMarkdownEditor(page, 'message')
  const lines = Array.from({ length: 11 }, (_, index) => `Line ${index + 1}`)
  lines[2] = '> ' + 'A long line in a fenced block. '.repeat(16).trimEnd()
  lines[4] = ''
  await setMarkdown(editor, ['```text', ...lines, '```'].join('\n'))

  const gutter = editor.locator('.tiptap-code-gutter')
  await expect(gutter).toBeVisible()
  const lineTops = (element: Element) => {
    const text = document.createTreeWalker(element, NodeFilter.SHOW_TEXT)
    const range = document.createRange()
    const tops = new Set<number>()
    for (let node = text.nextNode(); node; node = text.nextNode()) {
      range.selectNodeContents(node)
      for (const rect of range.getClientRects()) {
        if (rect.width > 0) tops.add(rect.top)
      }
    }
    return [...tops]
  }
  const numberTops = await gutter.evaluate(lineTops)
  const pre = editor.locator('.tiptap-code-body > pre')
  const codeTops = await pre.locator('code').evaluate(lineTops)

  expect(numberTops).toHaveLength(lines.length)
  expect(codeTops).toEqual(numberTops.filter((_, index) => lines[index]))

  const gutterLeft = (await gutter.boundingBox())?.x
  const scrollLeft = await pre.evaluate((element) => {
    element.scrollLeft = element.scrollWidth
    return element.scrollLeft
  })
  expect(scrollLeft).toBeGreaterThan(0)
  expect((await gutter.boundingBox())?.x).toBe(gutterLeft)
})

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

test('the third backtick opens code and its searchable picker changes the language', async ({ page }) => {
  const editor = await openMarkdownEditor(page, 'message')
  await setMarkdown(editor, '')
  await expect(editor).toBeFocused()
  await page.keyboard.type('```')
  await expect(editor.locator('pre > code')).toBeVisible()
  await page.keyboard.type('print(1)')
  const trigger = editor.getByRole('combobox', { name: 'Code block language' })
  await trigger.click()
  const search = page.getByRole('combobox', { name: 'Search languages' })
  const options = page.getByRole('listbox', { name: 'Languages' })
  await expect(search).toBeFocused()
  const scrollTop = await options.evaluate((list) => {
    list.scrollTop = list.scrollHeight
    return list.scrollTop
  })
  expect(scrollTop).toBeGreaterThan(0)
  for (
    const [alias, name] of [['js', 'JavaScript'], ['ts', 'TypeScript'], ['py', 'Python']]
  ) {
    await search.fill(alias)
    await expect(options.getByRole('option').first()).toHaveText(name)
  }
  await search.press('Enter')
  await expect(search).toBeHidden()
  await expect(trigger).toHaveText('Python')
  await expect(editor).toBeFocused()
  await editor.press('ControlOrMeta+s')
  await expect(page.getByLabel('Saved message markdown')).toHaveText(
    '```python\nprint(1)\n```',
  )
})

test('the language picker in a prompt can switch back to automatic detection', async ({ page }) => {
  const editor = await openMarkdownEditor(page, 'prompt')
  await setMarkdown(editor, '```ts\nprint(1)\n```')
  const trigger = editor.getByRole('combobox', { name: 'Code block language' })
  await expect(trigger).toHaveText('TypeScript')
  await trigger.press('Enter')

  const search = page.getByRole('combobox', { name: 'Search languages' })
  await expect(search).toBeFocused()
  await search.fill('auto')
  await page.getByRole('option', { name: 'Auto detect' }).click()
  await expect(search).toBeHidden()
  await expect(trigger).toHaveText(/^Auto · /)
  await expect(editor).toBeFocused()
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
