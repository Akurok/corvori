import { type Page, expect, test } from '@playwright/test'
import type { Editor } from '@tiptap/core'

async function openTitlePrompt(page: Page) {
  await page.goto('/?fixture=provider-connections')
  await page.getByRole('button', { name: 'Change prompt' }).click()
  const dialog = page.getByRole('dialog', { name: 'Title prompt', exact: true })
  return dialog.getByRole('textbox')
}

test('a trailing list only gains a paragraph when the user exits the list', async ({ page }) => {
  const editor = await openTitlePrompt(page)

  for (const prefix of ['-', '1.']) {
    await editor.evaluate(
      (element: HTMLElement & { editor?: Editor }, prefix) => {
        const current = element.editor!
        current.commands.setContent(`${prefix} Last item`, {
          contentType: 'markdown',
        })
        current.chain().focus('end').run()
      },
      prefix,
    )
    await editor.press('ArrowDown')
    await expect(editor.locator(':scope > p')).toHaveCount(0)

    await editor.press('Enter')
    await expect(editor.locator('li')).toHaveText(['Last item', ''])
    await editor.press('Enter')
    await expect(editor.locator('li')).toHaveText(['Last item'])
    await expect(editor.locator(':scope > p')).toBeEmpty()
    await editor.press('Backspace')
    await expect(editor.locator(':scope > p')).toHaveCount(0)
  }
})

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
  const [first, empty, next] = await editor.evaluate((element) =>
    Array.from(element.querySelectorAll('li'), (item) => {
      const { top, bottom } = item.getBoundingClientRect()
      return { top, bottom }
    })
  )
  const itemGap = empty.top - first.bottom
  expect(itemGap).toBeGreaterThanOrEqual(0)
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

test('Backspace clears an empty bullet list before deleting the prompt line', async ({
  page,
}) => {
  const editor = await openTitlePrompt(page)
  await editor.fill('A few things:')
  await editor.press('End')
  await editor.press('Enter')
  await editor.pressSequentially('- x')
  const list = editor.locator('ul')
  await expect(list).toContainText('x')

  await editor.press('Backspace')
  await expect(list).toHaveCount(1)
  await editor.press('Backspace')
  await expect(list).toHaveCount(0)
  const paragraphs = editor.locator(':scope > p')
  await expect(paragraphs).toHaveText(['A few things:', ''])

  await editor.press('Backspace')
  await expect(paragraphs).toHaveText(['A few things:'])
  await editor.pressSequentially(' next')
  await expect(paragraphs).toHaveText(['A few things: next'])
})

test('Backspace edits heading markers before deleting the prompt line', async ({
  page,
}) => {
  const editor = await openTitlePrompt(page)
  await editor.fill('A few things:')
  await editor.press('End')
  await editor.press('Enter')
  await editor.pressSequentially('## x')
  const heading = editor.locator('h2')
  await expect(heading).toHaveText('## x')

  await editor.press('Backspace')
  await expect(heading).toHaveText('##')
  await editor.press('Backspace')
  const paragraphs = editor.locator(':scope > p')
  await expect(paragraphs).toHaveText(['A few things:', '##'])

  await editor.pressSequentially('# ')
  await expect(editor.locator('h3')).toHaveText('###')
  await editor.press('ArrowLeft')
  await editor.press('Backspace')
  await expect(heading).toHaveText('##')

  await editor.press('End')
  await editor.press('Backspace')
  await editor.press('Backspace')
  await expect(paragraphs).toHaveText(['A few things:', '#'])
  await editor.press('Backspace')
  await expect(paragraphs).toHaveText(['A few things:', ''])
  await editor.press('Backspace')
  await expect(paragraphs).toHaveText(['A few things:'])
})

test('saving an agent prompt keeps both blank lines around a heading deleted', async ({
  page,
}) => {
  const condition = "#if fileExists('AGENTS.md')"
  const heading = '## AGENTS.md'
  const body = "Read these instructions.\n{{readFile('AGENTS.md')}}\n#endif"
  const source = [condition, heading, body].join('\n\n')
  await page.goto(
    `/?fixture=provider-connections&agentPrompt=${encodeURIComponent(source)}`,
  )

  const edit = page.getByRole('button', { name: 'Edit agent prompt' })
  await edit.click()
  const dialog = page.getByRole('dialog', { name: 'Edit Prompt' })
  const editor = dialog.locator('.ProseMirror')
  const paragraphs = editor.locator(':scope > p')
  const bodyLines = body.split('\n')
  await expect(paragraphs).toHaveText([condition, '', '', ...bodyLines])
  for (const count of [1, 0]) {
    await paragraphs.nth(1).click()
    await editor.press('Backspace')
    await expect(paragraphs).toHaveText([
      condition,
      ...Array<string>(count).fill(''),
      ...bodyLines,
    ])
  }
  await dialog.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(dialog).toBeHidden()

  await edit.click()
  await expect(editor.getByRole('heading', { name: 'AGENTS.md' })).toBeVisible()
  await expect(paragraphs).toHaveText([condition, ...bodyLines])
  const saved = page.getByLabel('Saved agent prompt')
  expect(await saved.textContent()).toBe([condition, heading, body].join('\n'))
})
