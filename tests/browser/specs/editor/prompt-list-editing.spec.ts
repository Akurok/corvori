import { type Page, expect, test } from '@playwright/test'
import type { Editor } from '@tiptap/core'

async function openTitlePrompt(page: Page) {
  await page.goto('/?fixture=provider-connections')
  await page.getByRole('button', { name: 'Change prompt' }).click()
  const dialog = page.getByRole('dialog', { name: 'Title prompt', exact: true })
  return dialog.getByRole('textbox')
}

test('an empty bullet keeps the same spacing before an adjacent list', async ({
  page,
}) => {
  const editor = await openTitlePrompt(page)
  await editor.evaluate((element: HTMLElement & { editor?: Editor }) => {
    const current = element.editor!
    // Changing bullet markers starts a separate Markdown list.
    current.commands.setContent('- First\n* Next\n\nAfter the list', {
      contentType: 'markdown',
    })
    current.chain().focus('start').selectTextblockEnd().run()
  })
  await editor.press('Enter')

  const bullets = editor.locator('li')
  await expect(bullets).toHaveText(['First', '', 'Next'])
  const [first, empty, next] = await bullets.evaluateAll((items) =>
    items.map((item) => {
      const { top, bottom } = item.getBoundingClientRect()
      return { top, bottom }
    })
  )
  const itemGap = empty.top - first.bottom
  expect(itemGap).toBeGreaterThan(0)
  expect(next.top - empty.bottom).toBeCloseTo(itemGap, 1)
})

test('Backspace removes an empty paragraph after a prompt list', async ({
  page,
}) => {
  const editor = await openTitlePrompt(page)
  await editor.evaluate((element: HTMLElement & { editor?: Editor }) => {
    const current = element.editor!
    current.commands.setContent({
      type: 'doc',
      content: [
        { type: 'paragraph', content: [{ type: 'text', text: 'Rules:' }] },
        {
          type: 'bulletList',
          content: [
            {
              type: 'listItem',
              content: [
                {
                  type: 'paragraph',
                  content: [{ type: 'text', text: 'Rule' }],
                },
              ],
            },
          ],
        },
        { type: 'paragraph' },
        { type: 'paragraph', content: [{ type: 'text', text: 'Request' }] },
      ],
    })
    current.chain().focus('end').selectTextblockStart().run()
  })

  await editor.press('Backspace')
  await expect(editor.locator(':scope > p')).toHaveText(['Rules:', 'Request'])
})
