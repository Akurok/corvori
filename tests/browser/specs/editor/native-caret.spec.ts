import type { Locator, Page } from '@playwright/test'
import { expect, test } from '@playwright/test'

import { openMarkdownEditor, readBlockCaret, setBlockCaret, setMarkdown } from './markdown-editor-fixtures'

test('vertical arrows visit wrapped prose, a directive, headings, and blank paragraphs', async ({ page }) => {
  const editor = await openMarkdownEditor(page, 'prompt')
  await editor.evaluate((element) => {
    element.style.maxWidth = '20ch'
  })
  const prose = 'The original saved prompt that needs approval.'
  await setMarkdown(editor,
    `${prose}\n\n#if fileExists('x')\n## Next\n\nThe user will\n\nEnd`)
  await setBlockCaret(editor, 0)
  await page.keyboard.press('ArrowDown')
  expect(await readBlockCaret(editor)).toMatchObject({ block: 0 })
  expect((await readBlockCaret(editor)).offset).toBeGreaterThan(0)
  await setBlockCaret(editor, 0, prose.length)
  await page.keyboard.press('End')
  for (const block of [1, 2, 3, 4, 5, 6, 7]) {
    await stepToAdjacentBlock(page, editor, 'ArrowDown', block)
  }

  for (const block of [6, 5, 4, 3, 2, 1, 0]) {
    await stepToAdjacentBlock(page, editor, 'ArrowUp', block)
  }
})

async function stepToAdjacentBlock(
  page: Page,
  editor: Locator,
  key: 'ArrowDown' | 'ArrowUp',
  block: number,
) {
  const start = await readBlockCaret(editor)
  let current = start
  for (let i = 0; i < 6 && current.block === start.block; i++) {
    const previous = current
    await page.keyboard.press(key)
    await expect.poll(() => readBlockCaret(editor)).not.toEqual(previous)
    current = await readBlockCaret(editor)
  }
  expect(current).toMatchObject({ block })
}

test('horizontal arrows stop before the first letter after a soft wrap', async ({ page, browserName }) => {
  const editor = await openMarkdownEditor(page, 'composer')
  await editor.evaluate((element) => {
    Object.assign(element.style, {
      fontFamily: 'monospace',
      width: '10ch',
      padding: '0',
      '--markdown-selection-gutter': '0px',
      '--markdown-selection-gutter-end': '0px',
    })
  })
  await setMarkdown(editor, 'original saved')
  const paragraph = editor.locator('p')
  const wrapsBeforeSaved = await paragraph.evaluate(async (element) => {
    await document.fonts.ready
    const text = element.firstChild!
    const range = document.createRange()
    range.setStart(text, 7)
    range.setEnd(text, 8)
    const firstLine = range.getBoundingClientRect().top
    range.setStart(text, 9)
    range.setEnd(text, 10)
    return range.getBoundingClientRect().top > firstLine
  })
  expect(wrapsBeforeSaved).toBe(true)

  const caretOffset = () => paragraph.evaluate(element => {
    const selection = document.getSelection()!
    return selection.anchorNode === element.firstChild ? selection.anchorOffset : -1
  })
  await setBlockCaret(editor, 0, 8)
  await page.keyboard.press('ArrowRight')
  await expect.poll(caretOffset).toBe(9)
  await page.keyboard.press('ArrowRight')
  // Gecko can stop at both visual sides of the wrap at the same DOM offset.
  if (browserName === 'firefox' && await caretOffset() === 9) {
    await page.keyboard.press('ArrowRight')
  }
  await expect.poll(caretOffset).toBe(10)
  await page.keyboard.press('ArrowLeft')
  await expect.poll(caretOffset).toBe(9)
})

test('vertical arrows preserve the column across a blank line and a short line', async ({ page }) => {
  const editor = await openMarkdownEditor(page, 'composer')
  await editor.evaluate((element) => {
    element.style.fontFamily = 'monospace'
  })
  await setMarkdown(editor,
    '0123456789 needs review\n\napproval.\n\n0123456789 needs review')
  await setBlockCaret(editor, 0, 6)
  for (const [block, offset] of [[1, 0], [2, 6], [3, 0], [4, 6]]) {
    await page.keyboard.press('ArrowDown')
    await expect.poll(() => readBlockCaret(editor)).toMatchObject({ block, offset })
  }
  for (const [block, offset] of [[3, 0], [2, 6], [1, 0], [0, 6]]) {
    await page.keyboard.press('ArrowUp')
    await expect.poll(() => readBlockCaret(editor)).toMatchObject({ block, offset })
  }
})

for (const surface of ['composer', 'prompt', 'plan', 'message'] as const) {
  test(`${surface} visits each wrapped row from a blank line`, async ({ page }) => {
    const editor = await openMarkdownEditor(page, surface)
    const first = 'collaborate until their intended '
    const prose = first + 'goal is completely handled.'
    await setMarkdown(editor, `Before\n${prose}`)
    await editor.evaluate((element, width) => {
      element.style.boxSizing = 'content-box'
      element.style.fontFamily = 'monospace'
      element.style.width = `${width}ch`
    }, first.length + 1)
    await setBlockCaret(editor, 1, prose.length)
    await page.keyboard.press('Shift+Enter')
    await expect.poll(() => readBlockCaret(editor)).toMatchObject({ block: 2, offset: 0 })
    for (const offset of [first.length, 0]) {
      await page.keyboard.press('ArrowUp')
      await expect.poll(() => readBlockCaret(editor)).toMatchObject({ block: 1, offset })
    }
    await page.keyboard.press('ArrowDown')
    await expect.poll(() => readBlockCaret(editor)).toMatchObject({ block: 1, offset: first.length })
    await page.keyboard.press('ArrowDown')
    await expect.poll(() => readBlockCaret(editor)).toMatchObject({ block: 2, offset: 0 })
  })

  test(`${surface} moves up from a newly inserted blank line at column zero`, async ({ page }) => {
    const editor = await openMarkdownEditor(page, surface)
    const prose = 'writing in documents, slides or other artifacts as well.'
    await setMarkdown(editor, prose)
    await setBlockCaret(editor, 0, prose.length)
    await page.keyboard.press('Shift+Enter')
    await expect.poll(() => readBlockCaret(editor)).toEqual({ block: 1, offset: 0, text: '' })
    await page.keyboard.press('ArrowUp')
    await expect.poll(() => readBlockCaret(editor)).toMatchObject({ block: 0, offset: 0 })
  })
}

test('vertical arrows keep the column when the destination row is clipped', async ({ page }) => {
  const editor = await openMarkdownEditor(page, 'message')
  await setMarkdown(editor, '0123456789 0123456789\n\nLast line of text')
  await editor.evaluate((element) => {
    Object.assign(element.style, {
      fontFamily: 'monospace',
      width: '20ch',
      maxHeight: '1lh',
      overflowY: 'auto',
    })
  })
  await setBlockCaret(editor, 2, 5)
  await page.keyboard.press('ArrowUp')
  await expect.poll(() => readBlockCaret(editor)).toMatchObject({ block: 1, offset: 0 })
  await editor.locator('p').nth(1).evaluate(line => line.scrollIntoView({ block: 'center' }))
  await expect(editor.locator('p').first()).not.toBeInViewport()
  await page.keyboard.press('ArrowUp')
  await expect.poll(() => readBlockCaret(editor)).toMatchObject({ block: 0, offset: 16 })
  await page.keyboard.press('ArrowDown')
  await expect.poll(() => readBlockCaret(editor)).toMatchObject({ block: 1, offset: 0 })
  await expect(editor.locator('p').last()).not.toBeInViewport({ ratio: 0.5 })
  await page.keyboard.press('ArrowDown')
  await expect.poll(() => readBlockCaret(editor)).toMatchObject({ block: 2, offset: 5 })
})

test('Composer opens an eval block while typing and indents its body', async ({ page }) => {
  const editor = await openMarkdownEditor(page, 'composer')
  await setMarkdown(editor, '')
  await editor.pressSequentially('#eval')
  await expect(editor.locator('p')).toHaveText(['#eval', '', '#end'])
  await page.keyboard.type('const value = {')
  await page.keyboard.press('Shift+Enter')
  await expect(editor.locator('p')).toHaveText([
    '#eval',
    'const value = {',
    '',
    '}',
    '#end',
  ])
})
