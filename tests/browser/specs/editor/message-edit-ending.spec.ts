import { expect, test } from '@playwright/test'

const messageEndings = [
  { source: 'Last line\n\n' },
  { source: '> Last quoted line', exitFrom: 'blockquote p' },
  { source: '```\ncode\n```', exitFrom: 'pre code' },
  { source: '| Label |\n| --- |\n| Last cell |', exitFrom: 'tr:last-child td' },
]

for (const { source, exitFrom } of messageEndings) {
  test(`opening a message ending in ${JSON.stringify(source)} adds no empty line`, async ({ page }) => {
    await page.goto(
      `/?fixture=script-menus&message=${encodeURIComponent(source)}`,
    )
    await page.getByRole('button', { name: 'Start editing' }).click()
    const editor = page.locator('[data-slot="text-block"] .ProseMirror')
    await expect(editor).toBeFocused()
    await expect(editor.locator(':scope > *')).toHaveCount(1)
    await expect(editor.locator('br:not(.ProseMirror-trailingBreak)'))
      .toHaveCount(0)

    if (exitFrom) {
      await editor.locator(exitFrom).evaluate((block) => {
        document.getSelection()!.collapse(block, block.childNodes.length)
      })
      await page.keyboard.press('ArrowDown')
      await page.keyboard.insertText('New paragraph')
      await expect(editor.locator(':scope > p')).toHaveText('New paragraph')
    }
  })
}
