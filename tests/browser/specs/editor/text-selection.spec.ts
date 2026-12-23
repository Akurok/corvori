import { expect, type Locator, type Page, test } from '@playwright/test'
import sharp from 'sharp'

import { openMarkdownEditor, setBlockCaret, setMarkdown } from './markdown-editor-fixtures'

type Clip = NonNullable<Parameters<Page['screenshot']>[0]>['clip']

async function screenshotPixels(page: Page, clip: Clip) {
  const screenshot = await page.screenshot({ clip, scale: 'css' })
  return sharp(screenshot).removeAlpha().raw().toBuffer()
}

async function blankLineStrip(line: Locator) {
  const clip = await line.evaluate((element) => {
    const { top, bottom } = element.getBoundingClientRect()
    const { left } = element.querySelector('br')!.getBoundingClientRect()
    const y = Math.ceil(top)
    return { x: Math.ceil(left) + 2, y, width: 1, height: Math.floor(bottom) - y }
  })
  return screenshotPixels(line.page(), clip)
}

function characterRects(line: Locator, offsets: number[]) {
  return line.evaluate((element, offsets) => {
    const rects = []
    let offset = 0
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT)
    while (walker.nextNode()) {
      const node = walker.currentNode
      const text = node.textContent!
      for (const index of offsets) {
        if (index < offset || index >= offset + text.length) continue
        const range = document.createRange()
        range.setStart(node, index - offset)
        range.setEnd(node, index - offset + 1)
        const { left, top, width, height } = range.getBoundingClientRect()
        rects.push({ left, top, width, height })
      }
      offset += text.length
    }
    return rects
  }, offsets)
}

test('dragging a text selection paints a narrow strip through the blank paragraphs', async ({ page, browserName }) => {
  const editor = await openMarkdownEditor(page, 'prompt')
  await setMarkdown(editor, '#if test test\n\n\n#endif')
  await setBlockCaret(editor, 3, 3)
  const lines = editor.locator('p')
  const blank = lines.nth(1)
  const nextBlank = lines.nth(2)
  const background = await blankLineStrip(blank)
  const start = await lines.last().locator('.interp-kw').boundingBox()
  const end = await lines.first().locator('.interp-kw').boundingBox()
  await page.mouse.move(start!.x + start!.width / 2, start!.y + start!.height / 2)
  await page.mouse.down()
  await page.mouse.move(end!.x + 1, end!.y + end!.height / 2, { steps: 8 })
  await page.mouse.up()

  expect(await page.evaluate(() => getSelection()?.toString())).toContain('test test')
  const selectedColor = (await blankLineStrip(blank)).subarray(0, 3)
  expect(selectedColor).not.toEqual(background.subarray(0, 3))
  for (const line of [blank, nextBlank]) {
    const strip = await blankLineStrip(line)
    expect(strip.every((channel, index) => channel === selectedColor[index % 3])).toBe(true)
  }
  // Headless WebKit screenshots omit the native text selection paint.
  if (browserName !== 'webkit') {
    const [space] = await characterRects(lines.first(), [8])
    const textSelection = await screenshotPixels(page, {
      x: Math.floor(space.left + space.width / 2),
      y: Math.floor(space.top + space.height / 2),
      width: 1,
      height: 1,
    })
    expect(selectedColor).toEqual(textSelection)
  }

  await page.keyboard.press('ArrowRight')
  await expect.poll(() => blankLineStrip(blank)).toEqual(background)
})

test('keyboard selection marks a blank line once its ending break is selected', async ({ page }) => {
  const editor = await openMarkdownEditor(page, 'plan')
  await setMarkdown(editor, 'Before\n\nAfter')
  await setBlockCaret(editor, 0, 'Before'.length)
  const selected = editor.locator('.tiptap-selected-blank-line')

  await page.keyboard.press('Shift+ArrowRight')
  await expect(selected).toHaveCount(0)
  await page.keyboard.press('Shift+ArrowRight')
  await expect(selected).toHaveCount(1)
  await page.keyboard.press('Shift+ArrowLeft')
  await expect(selected).toHaveCount(0)
})

test('the spaces in an interpreter directive have the same selection geometry', async ({ page }) => {
  const editor = await openMarkdownEditor(page, 'prompt')
  await setMarkdown(editor, '#if test test')
  await page.evaluate(() => document.fonts.ready)
  const [separator, innerSpace] = await characterRects(editor.locator('p'), [3, 8])
  expect(Math.abs(separator.width - innerSpace.width)).toBeLessThanOrEqual(1)
  expect(separator.height).toBe(innerSpace.height)
})
