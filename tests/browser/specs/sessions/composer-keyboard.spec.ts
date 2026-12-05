import { APP_ID } from '@cv/core/const'
import { expect, type Locator, test } from '@playwright/test'
import type { Editor } from '@tiptap/core'

function setCaret(editor: Locator, position: number) {
  return editor.evaluate((element: HTMLElement & { editor: Editor }, pos) => {
    element.editor.commands.setTextSelection(pos)
  }, position)
}

function readCaret(editor: Locator) {
  return editor.evaluate((element: HTMLElement & { editor: Editor }) =>
    element.editor.state.selection.head
  )
}

test('Shift+Enter inserts newlines in an empty composer with an active agent', async ({ page }) => {
  await page.goto('/?fixture=notes&id=notes&composer&activeAgent')
  const composer = page.locator('[data-slot="chat-box"]')
  const editor = composer.locator('[contenteditable="true"]')
  await expect(composer.getByRole('button', { name: 'Send' })).toBeEnabled()
  await editor.click()

  const newlines = editor.locator('br:not(.ProseMirror-trailingBreak)')
  for (const count of [1, 2]) {
    await page.keyboard.press('Shift+Enter')
    await expect(newlines).toHaveCount(count)
  }
  await expect(page.locator('body')).not.toHaveAttribute('data-agent-invoked',
    'true')

  await page.keyboard.press('Enter')
  await expect(page.locator('body')).toHaveAttribute('data-agent-invoked',
    'true')
})

test('Arrow keys move through every blank line in the composer', async ({ page }) => {
  await page.goto('/?fixture=notes&id=notes&composer')
  const editor = page.locator('[data-slot="chat-box"] [contenteditable="true"]')
  await editor.click()
  await page.keyboard.insertText('test')
  for (let count = 0; count < 8; count++) {
    await page.keyboard.press('Shift+Enter')
  }
  await page.keyboard.insertText('test')
  await page.keyboard.press('Shift+Enter')

  await setCaret(editor, 3)
  const caret = () => readCaret(editor)
  for (const pos of [6, 7, 8, 9, 10, 11, 12, 15, 18]) {
    await page.keyboard.press('ArrowDown')
    await expect.poll(caret).toBe(pos)
  }
  for (const pos of [15, 12, 11, 10, 9, 8, 7, 6, 3]) {
    await page.keyboard.press('ArrowUp')
    await expect.poll(caret).toBe(pos)
  }

  await page.keyboard.press('Shift+ArrowDown')
  await expect.poll(caret).toBe(6)
  expect(
    await editor.evaluate((element: HTMLElement & { editor: Editor }) =>
      element.editor.state.selection.anchor
    ),
  ).toBe(3)
})

test('Arrow Down follows wrapped text before moving onto a blank line', async ({ page }) => {
  await page.setViewportSize({ width: 650, height: 640 })
  await page.goto('/?fixture=notes&id=notes&composer')
  const editor = page.locator('[data-slot="chat-box"] [contenteditable="true"]')
  const text = 'A soft-wrapped line of text. '.repeat(24).trim()
  await editor.click()
  await page.keyboard.insertText(text)
  await page.keyboard.press('Shift+Enter')
  await page.keyboard.press('Shift+Enter')
  await page.keyboard.insertText('Last line')

  await setCaret(editor, 1)
  await page.keyboard.press('ArrowDown')
  const caret = () => readCaret(editor)
  await expect.poll(caret).toBeGreaterThan(1)
  expect(await caret()).toBeLessThan(text.length + 1)

  await setCaret(editor, text.length + 1)
  await page.keyboard.press('ArrowDown')
  await expect.poll(caret).toBe(text.length + 2)
})

test('preserves consecutive and trailing newlines when reloading a draft', async ({ page }) => {
  await page.clock.install()
  await page.goto('/?fixture=notes&id=notes&composer')
  const editor = page.locator('[data-slot="chat-box"] [contenteditable="true"]')
  await editor.click()
  await page.keyboard.insertText('First line')
  for (let count = 0; count < 4; count++) {
    await page.keyboard.press('Shift+Enter')
  }
  await page.keyboard.insertText('Last line')
  await page.keyboard.press('Shift+Enter')
  await page.keyboard.press('Shift+Enter')

  const readDocument = () =>
    editor.evaluate(
      (element: HTMLElement & { editor: Editor }) => element.editor.getJSON(),
    )
  const readStoredDraft = () =>
    page.evaluate((key) => {
      const drafts = JSON.parse(localStorage.getItem(key) ?? '{}')
      return drafts.notes?.document
    }, `${APP_ID}-composer-drafts:owner`)

  const before = await readDocument()
  await expect.poll(readStoredDraft).toEqual(before)
  await page.reload()
  await expect.poll(readDocument).toEqual(before)

  await page.clock.pauseAt(new Date(Date.now() + 1_000))
  const withPendingBreak = await editor.evaluate(
    (element: HTMLElement & { editor: Editor }) => {
      const { editor } = element
      editor.commands.setTextSelection(editor.state.doc.content.size - 1)
      editor.commands.setHardBreak()
      return editor.getJSON()
    },
  )
  expect(withPendingBreak).not.toEqual(before)
  expect(await readStoredDraft()).toEqual(before)
  await page.reload()
  await page.clock.resume()
  await expect.poll(readDocument).toEqual(withPendingBreak)
})

test('only autolinks typed text with a clear URL or email pattern', async ({ page }) => {
  await page.goto('/?fixture=notes&id=notes&composer')
  const editor = page.locator('[data-slot="chat-box"] [contenteditable="true"]')
  await editor.click()

  for (const word of ['results.store', 'notes.zip', 'example.com']) {
    await page.keyboard.insertText(word)
    await page.keyboard.press('Space')
  }
  await expect(editor.locator('a')).toHaveCount(0)

  for (const [label, href] of [
    ['http://localhost:3000/docs', 'http://localhost:3000/docs'],
    ['www.example.com', 'http://www.example.com'],
    ['dev+tools@example.com', 'mailto:dev+tools@example.com'],
  ]) {
    await page.keyboard.insertText(label)
    await page.keyboard.press('Space')
    await expect(editor.getByRole('link', { name: label })).toHaveAttribute(
      'href',
      href,
    )
  }
})

test('pasting dotted text replaces the selection without creating a link', async ({ page }) => {
  await page.goto('/?fixture=notes&id=notes&composer')
  const editor = page.locator('[data-slot="chat-box"] [contenteditable="true"]')
  await editor.click()
  await page.keyboard.insertText('replace me')
  await editor.evaluate((element: HTMLElement & { editor: Editor }) => {
    element.editor.commands.selectAll()
    const clipboardData = new DataTransfer()
    clipboardData.setData('text/plain', 'results.store')
    element.dispatchEvent(
      new ClipboardEvent('paste', { bubbles: true, clipboardData }),
    )
  })

  await expect(editor).toHaveText('results.store')
  await expect(editor.locator('a')).toHaveCount(0)
})
