import { expect, type Locator, test } from '@playwright/test'
import type { Editor } from '@tiptap/core'
import sharp from 'sharp'

import { openMarkdownEditor, setBlockCaret, setMarkdown } from './markdown-editor-fixtures'

async function caretClip(editor: Locator, block: number, offset: number) {
  await setBlockCaret(editor, block, offset)
  return editor.evaluate((element: HTMLElement & { editor?: Editor }) => {
    const current = element.editor!
    const { left, top } = current.view.coordsAtPos(current.state.selection.head)
    return {
      x: Math.max(0, Math.floor(left) - 6),
      y: Math.max(0, Math.floor(top) - 14),
      width: 12,
      height: 50,
    }
  })
}

async function paintedHeight(editor: Locator, block: number, offset: number) {
  const clip = await caretClip(editor, block, offset)
  await editor.page().evaluate(() => new Promise(resolve => {
    requestAnimationFrame(() => requestAnimationFrame(resolve))
  }))
  let height = 0
  await expect.poll(async () => {
    const screenshot = await editor.page().screenshot({
      caret: 'initial',
      clip,
    })
    const { data, info } = await sharp(screenshot)
      .removeAlpha().raw().toBuffer({ resolveWithObject: true })
    height = 0
    for (let y = 0; y < info.height; y++) {
      for (let x = 0; x < info.width; x++) {
        const index = (y * info.width + x) * info.channels
        if (
          data[index]! > 220 && data[index + 1]! < 30 && data[index + 2]! > 220
        ) {
          height++
          break
        }
      }
    }
    return height
  }).toBeGreaterThan(0)
  return height
}

async function caretFontHeight(editor: Locator, block: number, offset: number) {
  await setBlockCaret(editor, block, offset)
  return editor.evaluate((element) => {
    const selection = element.ownerDocument.getSelection()
    const anchor = selection?.anchorNode
    const container = anchor instanceof HTMLElement ? anchor : anchor?.parentElement
    if (!selection?.isCollapsed || !container || !element.contains(container)) return 0
    const { fontSize, fontFamily } = getComputedStyle(container)
    const context = document.createElement('canvas').getContext('2d')!
    context.font = `${fontSize} ${fontFamily}`
    const { fontBoundingBoxAscent, fontBoundingBoxDescent } = context.measureText('M')
    return fontBoundingBoxAscent + fontBoundingBoxDescent
  })
}

for (const surface of ['composer', 'prompt', 'plan', 'message'] as const) {
  test(`${surface} uses a consistent native caret height`, async ({ page, browserName }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' })
    const editor = await openMarkdownEditor(page, surface)
    await setMarkdown(editor, 'Plain text\n\n**Formatted** text\nLast line')
    await page.addStyleTag({
      content: '.ProseMirror, .ProseMirror * { caret-color: #ff00ff; }',
    })
    // Firefox's page screenshots omit the painted caret.
    const measure = browserName === 'firefox' ? caretFontHeight : paintedHeight
    const baseline = await measure(editor, 0, 3)
    expect(baseline).toBeGreaterThan(0)
    for (const [block, offset] of [[1, 0], [2, 4], [3, 5]]) {
      const height = await measure(editor, block, offset)
      expect(Math.abs(height - baseline),
        `paragraph ${block}: ${height}px vs ${baseline}px`)
        .toBeLessThanOrEqual(1)
    }
  })
}
