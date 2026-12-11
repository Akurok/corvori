import type { Locator, Page } from '@playwright/test'
import { expect, test } from '@playwright/test'

async function openMessageEditor(page: Page) {
  await page.setViewportSize({ width: 1100, height: 620 })
  await page.goto('/?fixture=notes&id=notes&keyboardEdit=newlines')
  const transcript = page.locator('[data-slot="transcript-window"]')
  const column = page.locator('.chat-transcript-column')
  await expect(column.locator('..')).toHaveCSS('opacity', '1')
  const message = transcript.locator(
    '[data-row-kind="group"][data-message-id="keyboard-edit"]',
  )
  const composer = page.locator('[data-slot="chat-box"] .ProseMirror')
  await composer.click()
  await page.keyboard.press('ArrowUp')
  const editor = message.locator('.ProseMirror')
  await expect(editor).toBeFocused()
  return { transcript, message, editor }
}

test('adding a visible line keeps a partially scrolled message in place', async ({ page }) => {
  const { transcript, editor } = await openMessageEditor(page)

  await editor.evaluate((element) => {
    window.scrollBy(0, element.getBoundingClientRect().top + 20)
  })
  const editorTop = () => editor.evaluate(el => el.getBoundingClientRect().top)
  await expect.poll(editorTop).toBeCloseTo(-20, 0)
  const scrollY = await page.evaluate(() => window.scrollY)
  const height = () =>
    transcript.evaluate(el => el.getBoundingClientRect().height)
  const before = await height()

  await page.keyboard.press('Enter')
  await expect.poll(height).toBeGreaterThan(before)
  expect(await page.evaluate(() => window.scrollY)).toBeCloseTo(scrollY, 0)
  expect(await editorTop()).toBeCloseTo(-20, 0)

  for (let count = 0; count < 8; count++) {
    await page.keyboard.press('Enter')
  }
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(
    scrollY,
  )
})

test('keeps new lines above the transcript fade', async ({ page }) => {
  const { editor } = await openMessageEditor(page)
  const fade = page.locator('[data-slot="chat-bottom-fade"]')
  await expect(fade).toBeVisible()
  for (let count = 0; count < 10; count++) {
    await page.keyboard.press('Enter')
  }
  await expectCaretAboveFade(editor)
})

test('keeps the active text line above the edit toolbar', async ({ page }) => {
  const { editor } = await openMessageEditor(page)
  const toolbar = page.locator('[data-slot="chat-toolbar"]')
  await expect(toolbar.getByRole('button', { name: 'Save edit' })).toBeVisible()
  await expect(toolbar).toHaveCSS('opacity', '1')
  for (let count = 0; count < 10; count++) {
    await page.keyboard.press('Enter')
  }
  const text = 'Text across the message editor '.repeat(3).trimEnd()
  await page.keyboard.insertText(text)

  await expect(editor).toContainText(text)
  await expect.poll(() => editor.evaluate((element) => {
    const toolbar = element.closest('[data-slot="chat-layout"]')!
      .querySelector('[data-slot="chat-toolbar"]')!
    const selection = document.getSelection()!
    const range = selection.getRangeAt(0).cloneRange()
    range.setStart(range.startContainer, range.startOffset - 1)
    const textBottom = range.getBoundingClientRect().bottom
    return textBottom - toolbar.getBoundingClientRect().top
  })).toBeLessThanOrEqual(1)
})

test('reveals the caret after a multiline paste grows the message', async ({ page }) => {
  const { editor } = await openMessageEditor(page)
  await editor.evaluate((element) => {
    const clipboardData = new DataTransfer()
    const lines = Array.from({ length: 60 }, (_, i) => `Pasted line ${i + 1}`)
    clipboardData.setData('text/plain', lines.join('\n'))
    element.dispatchEvent(
      new ClipboardEvent('paste', {
        bubbles: true,
        cancelable: true,
        clipboardData,
      }),
    )
  })
  await expect(editor).toContainText('Pasted line 60')
  await expectCaretAboveFade(editor)
})

async function expectCaretAboveFade(editor: Locator) {
  await expect(editor).toHaveAttribute('data-prose-caret', '')
  await expect.poll(() => editor.evaluate((element) => {
    const { top } = element.getBoundingClientRect()
    const caretY = parseFloat(element.style.getPropertyValue('--prose-caret-y'))
    const height = parseFloat(
      element.style.getPropertyValue('--prose-caret-height'),
    )
    const fadeTop = document.querySelector('[data-slot="chat-bottom-fade"]')!
      .getBoundingClientRect().top
    return top + caretY + height - fadeTop
  })).toBeLessThanOrEqual(1)
}

test('the message row shrinks when lines are deleted during editing', async ({ page }) => {
  const { message, editor } = await openMessageEditor(page)
  const height = () => message.evaluate(el => el.getBoundingClientRect().height)
  const original = await height()
  await page.keyboard.press('ControlOrMeta+a')
  await page.keyboard.insertText('Short edit')

  await expect(editor).toHaveText('Short edit')
  await expect.poll(height).toBeLessThan(original / 2)
})
