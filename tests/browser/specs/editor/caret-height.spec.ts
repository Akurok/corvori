import { expect, type Locator, test } from '@playwright/test'
import type { Editor } from '@tiptap/core'
import sharp from 'sharp'

async function caretClip(editor: Locator, offset: number) {
  return editor.evaluate((element: HTMLElement & { editor?: Editor }, pos) => {
    const current = element.editor!
    current.view.focus()
    current.commands.setTextSelection(pos)
    const { left, top } = current.view.coordsAtPos(pos)
    return {
      x: Math.floor(left) - 6,
      y: Math.floor(top) - 14,
      width: 12,
      height: 50,
    }
  }, offset)
}

async function paintedHeight(editor: Locator, offset: number) {
  const clip = await caretClip(editor, offset)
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

test('message caret has a consistent height across text and hard breaks', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.goto('/?fixture=script-menus&message=Plain%0A%0ASecond%0AThird')
  await page.getByRole('button', { name: 'Start editing' }).click()
  const editor = page.locator('[data-slot="text-block"] .ProseMirror')
  await expect(editor).toBeFocused()
  await page.addStyleTag({
    content: `
    .ProseMirror { color: #ff00ff; }
    .ProseMirror p { color: black; }
    .ProseMirror:not([data-prose-caret]) p { caret-color: #ff00ff; }
  `,
  })

  const firstLine = await paintedHeight(editor, 2)
  for (const offset of [7, 9, 16]) {
    const height = await paintedHeight(editor, offset)
    expect(Math.abs(height - firstLine),
      `caret at offset ${offset}: ${height}px vs ${firstLine}px`)
      .toBeLessThanOrEqual(1)
  }
  await page.keyboard.insertText('X')
  await expect(editor.locator('p')).toContainText('TXhird')
})

test('the painted caret stays visible while typing and blinks after a pause', async ({ page }) => {
  await page.clock.install()
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await page.goto('/?fixture=script-menus&message=First%0ASecond')
  await page.getByRole('button', { name: 'Start editing' }).click()
  const editor = page.locator('[data-slot="text-block"] .ProseMirror')
  await expect(editor).toHaveAttribute('data-prose-caret')
  await page.clock.pauseAt(new Date(Date.now() + 1_000))

  const animation = () => editor.evaluate(element => {
    const style = getComputedStyle(element, '::after')
    return {
      name: style.animationName,
      duration: style.animationDuration,
      opacity: style.opacity,
    }
  })
  expect(await animation()).toMatchObject({ name: 'blink', duration: '1.2s' })

  for (const letter of 'abc') {
    await page.keyboard.insertText(letter)
    await page.clock.runFor(250)
    expect(await animation()).toMatchObject({ name: 'none', opacity: '1' })
  }
  await page.clock.runFor(250)
  expect(await animation()).toMatchObject({ name: 'blink', duration: '1.2s' })
})
