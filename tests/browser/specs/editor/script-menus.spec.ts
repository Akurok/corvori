import { expect, type Page, test } from '@playwright/test'

import {
  openMarkdownEditor,
  pasteExternalText,
  readBlockCaret,
  setBlockCaret,
} from './markdown-editor-fixtures'

async function mockClipboard(page: Page) {
  await page.addInitScript(() => {
    let clipboard = ''
    Object.defineProperty(navigator, 'clipboard', {
      value: {
        writeText: async (value: string) => {
          clipboard = value
        },
        readText: async () => clipboard,
      },
    })
  })
}

test.beforeEach(async ({ page }) => {
  await page.goto('/?fixture=script-menus')
  await expect(page.getByTestId('message')).toBeVisible()
})

for (const readOnly of [false, true]) {
  test(`the message context menu omits Scripts (read only: ${readOnly})`, async ({ page }) => {
    if (readOnly) await page.getByLabel('Read only').check()
    await page.getByTestId('message').click({ button: 'right' })
    await expect(
      page.getByRole('menuitem', { name: 'Copy Message', exact: true }),
    ).toBeVisible()
    await expect(page.getByRole('menu').getByRole('separator')).toHaveCount(0)
    await expect(
      page.getByRole('menuitem', { name: 'Scripts', exact: true }),
    ).toHaveCount(0)
    await expect(page.getByRole('dialog')).toHaveCount(0)
    await expect(
      page.getByLabel('Editing message', { exact: true }),
    ).toHaveText('none')
    await expect(page.getByLabel('Script actions', { exact: true })).toHaveText(
      '0',
    )
    expect(new URL(page.url()).searchParams.has('view')).toBe(false)
  })
}

for (const role of ['user', 'assistant'] as const) {
  test(`separates the visible action groups for an attachment-only ${role} message`, async ({ page }) => {
    await page.goto(`/?fixture=script-menus&attachmentOnly=${role}`)
    await page.getByTestId('message').click({ button: 'right' })

    const menu = page.getByRole('menu')
    const hasRetry = role === 'assistant'
    await expect(menu.getByRole('menuitem')).toHaveText(
      hasRetry ? ['Retry Message', 'Delete Message'] : ['Delete Message'],
    )
    await expect(menu.getByRole('separator')).toHaveCount(hasRetry ? 1 : 0)
  })
}

test('the built-in bubble toolbar has formatting actions and no Delete action', async ({ page }) => {
  await expect(
    page.getByRole('button', { name: 'Clear formatting', exact: true }),
  ).toBeVisible()
  await expect(
    page.getByRole('button', { name: 'Bold', exact: true }),
  ).toBeVisible()
  await expect(
    page.getByRole('button', { name: 'Delete', exact: true }),
  ).toHaveCount(0)
})

test('finds a Hugeicons icon by alias and keeps it selected in the script picker', async ({ page }) => {
  await page.goto('/?fixture=script-menus&view=scripts')
  await page.getByRole('button', { name: 'New', exact: true }).click()
  const trigger = page.getByRole('button', { name: 'Choose icon' })
  const search = page.getByPlaceholder('Search icons…')
  const icon = page.getByRole('button', { name: 'home-01', exact: true })

  await trigger.click()
  await search.fill('house')
  await icon.click()
  await expect(search).toBeHidden()
  await expect(trigger.locator('svg')).toBeVisible()

  await trigger.click()
  await search.fill('house')
  await expect(icon).toHaveAttribute('aria-pressed', 'true')
})

test('Home and End move and extend the selection on the current script line', async ({ page }) => {
  await page.goto('/?fixture=script-menus&view=scripts')
  await page.getByRole('button', { name: 'New', exact: true }).click()
  const editor = page.locator('[data-slot="code-editor"]')
  const before = 'function run() {\n'
  const line = '  return "value"'
  const after = '\n\n}\n'
  const code = before + line + after
  await editor.press('ControlOrMeta+a')
  await editor.press('Backspace')
  await pasteExternalText(editor, code)
  await expect.poll(() => readBlockCaret(editor)).toMatchObject({ text: code })
  const start = before.length
  const end = start + line.length
  const middle = start + '  return '.length
  await setBlockCaret(editor, 0, middle)

  for (const [key, offset] of [['Home', start], ['End', end]] as const) {
    await editor.press(key)
    await expect.poll(() => readBlockCaret(editor)).toMatchObject({ offset })
  }

  const selectedText = () => page.evaluate(() => getSelection()?.toString())
  for (const [key, expected] of [
    ['Shift+Home', '  return '],
    ['Shift+End', '"value"'],
  ] as const) {
    await setBlockCaret(editor, 0, middle)
    await editor.press(key)
    await expect.poll(selectedText).toBe(expected)
  }

  for (const offset of [end + 1, code.length]) {
    await setBlockCaret(editor, 0, offset)
    for (const key of ['Home', 'End']) {
      await editor.press(key)
      await expect.poll(() => readBlockCaret(editor)).toMatchObject({ offset })
    }
  }
})

test('the editor menu runs scripts on the selection and opens the script manager', async ({ page }) => {
  await page.goto('/?fixture=script-menus&withScripts')
  await page.getByRole('button', { name: 'Start editing', exact: true }).click()
  const editor = page.getByTestId('message').locator('.ProseMirror')
  const menu = page.getByRole('menu')
  await expect(editor).toBeFocused()
  await editor.click({ button: 'right', modifiers: ['Shift'] })
  await expect(menu).toHaveCount(0)
  await editor.click()
  await editor.click({ button: 'right' })
  await expect(menu.getByRole('menuitem')).toHaveText([
    'Scripts',
    'Run Script…',
    'Cut',
    'Copy',
    'Paste',
    'Select all',
  ])
  await expect(menu.getByRole('separator')).toHaveCount(1)
  await expect(menu.getByRole('menuitem', { name: 'Cut' })).toBeDisabled()
  await editor.press('Escape')
  await expect(menu).toHaveCount(0)
  await editor.click({ button: 'right' })
  await menu.getByRole('menuitem', { name: 'Select all' }).click()
  await editor.click({ button: 'right' })
  await menu.getByRole('menuitem', { name: 'Run Script…' }).hover()
  const submenu = menu.getByRole('menu')
  await expect(
    submenu.getByRole('menuitem', { name: 'Replace message' }),
  ).toBeVisible()
  await submenu.getByRole('menuitem', { name: 'Uppercase selection' }).click()
  await expect(editor).toHaveText('FIXTURE TEXT')

  await editor.click({ button: 'right' })
  await menu.getByRole('menuitem', { name: 'Scripts', exact: true }).click()
  await expect(page.getByRole('dialog')).toBeVisible()
  await expect(page.getByLabel('Editing message', { exact: true })).toHaveText(
    'fixture',
  )
})

test('copies the link under the latest right-click, including through the open menu', async ({ page }) => {
  const firstUrl = 'https://example.test/first'
  const secondUrl = 'https://example.test/second'
  const message =
    `[**First link**](${firstUrl})\n\n[**Second link**](${secondUrl})\n\nPlain text`
  await mockClipboard(page)
  await page.goto(
    `/?fixture=script-menus&message=${encodeURIComponent(message)}`,
  )
  await page.getByLabel('Read only').check()
  const first = page.getByRole('link', { name: 'First link' }).locator('strong')
  const second = page
    .getByRole('link', { name: 'Second link' })
    .locator('strong')
  const copyLink = page.getByRole('menuitem', {
    name: 'Copy Link',
    exact: true,
  })
  const menu = page.getByRole('menu')

  await first.click({ button: 'right', position: { x: 2, y: 8 } })
  await expect(copyLink).toBeVisible()
  const secondBounds = (await second.boundingBox())!
  const x = Math.ceil(secondBounds.x) + 8
  const y = Math.ceil(secondBounds.y) + 8
  await expect
    .poll(() =>
      menu.evaluate(
        (popup, point) => popup.contains(document.elementFromPoint(point.x, point.y)),
        { x, y },
      )
    )
    .toBe(true)
  await page.mouse.click(x, y, { button: 'right' })
  await expect(menu).toHaveCSS('top', `${y}px`)
  await expect(menu.getByRole('menuitem', { name: 'Download' })).toHaveCount(0)
  await copyLink.click()
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(
    secondUrl,
  )

  await expect(menu).toBeHidden()
  await first.click({ button: 'right' })
  await expect(copyLink).toBeVisible()
  const plain = page.getByText('Plain text', { exact: true })
  const plainBounds = (await plain.boundingBox())!
  await page.mouse.click(plainBounds.x + 8, plainBounds.y + 8, {
    button: 'right',
  })
  await expect(copyLink).toHaveCount(0)
  await expect(
    menu.getByRole('menuitem', { name: 'Copy Message' }),
  ).toBeVisible()
})

test('copies the browser selection inside and outside the message', async ({ page }) => {
  await mockClipboard(page)
  await page.goto('/?fixture=script-menus&message=Fixture%20**text**%20here')
  await page.getByLabel('Read only').check()

  const message = page.getByTestId('message')
  const bold = message.locator('strong')
  const copySelection = page.getByRole('menuitem', { name: 'Copy Selection' })
  const copyMessage = page.getByRole('menuitem', { name: 'Copy Message' })
  const openMenu = () => message.click({ button: 'right', position: { x: 8, y: 8 } })
  const readClipboard = () => page.evaluate(() => navigator.clipboard.readText())

  await bold.evaluate((element) => {
    const start = element.previousSibling!
    const end = element.firstChild!
    document.getSelection()!.setBaseAndExtent(start, 3, end, 4)
  })
  await bold.click({ button: 'right' })
  await expect(copySelection).toBeVisible()
  await expect(copyMessage).toHaveCount(0)
  await openMenu()
  await copySelection.click({ button: 'right' })
  await copySelection.click()
  expect(await readClipboard()).toBe('ture text')

  const outsideText = page.getByText('Outside message', { exact: true })
  await outsideText.evaluate((text) => {
    document.getSelection()!.selectAllChildren(text)
  })
  await openMenu()
  await copySelection.click()
  expect(await readClipboard()).toBe('Outside message')

  const spanningText = await outsideText.evaluate((text) => {
    const start = document.querySelector('[data-testid="message"] strong')!
    const selection = document.getSelection()!
    selection.setBaseAndExtent(start.firstChild!, 0, text.firstChild!, 7)
    return selection.toString()
  })
  expect(spanningText).toMatch(/^text here\s+Outside$/)
  await openMenu()
  await copySelection.click()
  expect(await readClipboard()).toBe(spanningText)
})

for (const shape of ['checklist and image', 'single image'] as const) {
  test(`Copy Message preserves a ${shape} through Composer paste and send`, async ({ page }) => {
    await mockClipboard(page)
    const readClipboard = () => page.evaluate(() => navigator.clipboard.readText())
    const imageUrl = new URL('/favicon.png', page.url()).href
    const image = `![Sample image](${imageUrl} "Sample title")`
    const checklist = '- [x] Write the article\n- [ ] Add images\n- [ ] Publish'
    const withChecklist = shape === 'checklist and image'
    const markdown = withChecklist
      ? `${checklist}\n\n[Example](https://example.test)\n${image}`
      : image
    await page.goto(`/?fixture=script-menus&message=${encodeURIComponent(markdown)}`)

    await page.getByTestId('message').click({
      button: 'right',
      position: { x: 8, y: 8 },
    })
    await page.getByRole('menuitem', { name: 'Copy Message', exact: true }).click()
    await expect.poll(readClipboard).toBe(markdown)
    const copied = await readClipboard()

    const editor = await openMarkdownEditor(page, 'composer')
    await editor.click()
    await pasteExternalText(editor, copied)
    await editor.press('Enter')

    const sent = page.locator('[data-slot="message-row"][data-message-id^="sent-"]')
    const sentImage = sent.getByRole('img', { name: 'Sample image' })
    await expect(sentImage).toBeVisible()
    // Wait for the loaded image and composer to settle at the bottom of the transcript.
    await sentImage.evaluate(image => (image as HTMLImageElement).decode())
    await expect(page.locator('[data-slot="chat-box"]')).toBeInViewport({ ratio: 1 })
    await expect.poll(() =>
      page.evaluate(() => document.documentElement.scrollHeight - scrollY - innerHeight)
    ).toBeLessThanOrEqual(1)
    await sent.getByRole('button', { name: 'Copy message', exact: true }).click()
    await expect.poll(readClipboard).toBe(markdown)
    await expect(sentImage).toHaveAttribute('src', imageUrl)
    await expect(sentImage).toHaveAttribute('title', 'Sample title')
    if (withChecklist) {
      await expect(sent.getByRole('checkbox', { checked: true })).toHaveCount(1)
      await expect(sent.getByRole('checkbox', { checked: false })).toHaveCount(2)
    }
  })
}

test('dragging over rendered tasks selects the checkbox symbols', async ({ page }) => {
  await mockClipboard(page)
  const markdown = '- [x] Write the article\n- [ ] Add images'
  await page.goto(`/?fixture=script-menus&message=${encodeURIComponent(markdown)}`)
  const message = page.getByTestId('message')
  const checked = message.getByRole('checkbox', { checked: true })
  const finish = message.getByText('Add images', { exact: false })
  await expect(checked).toBeVisible()
  await expect(checked).toBeDisabled()
  const start = (await checked.boundingBox())!
  const end = (await finish.boundingBox())!
  await page.mouse.move(start.x + 1, start.y + start.height / 2)
  await page.mouse.down()
  await page.mouse.move(end.x + end.width - 1, end.y + end.height / 2, { steps: 10 })
  await page.mouse.up()

  const selected = await page.evaluate(() => getSelection()?.toString())
  expect(selected).toMatch(/☑ Write the article\s+☐ Add images/)
  await page.mouse.click(start.x + start.width / 2, start.y + start.height / 2, {
    button: 'right',
  })
  await page.getByRole('menuitem', { name: 'Copy Selection', exact: true }).click()
  expect(await page.evaluate(() => navigator.clipboard.readText()))
    .toMatch(/☑ Write the article\s+☐ Add images/)
})

test('app text selection and element dragging are opt-in', async ({ page }) => {
  await page.goto(
    '/?fixture=script-menus&message=%5BExample%5D(https%3A%2F%2Fexample.com)',
  )
  const button = page.getByRole('button', { name: 'Start editing' })
  const outsideText = page.getByText('Outside message', { exact: true })

  for (
    const [element, expected] of [
      [button, ''],
      [outsideText, 'Outside message'],
    ] as const
  ) {
    const { x, y, width, height } = (await element.boundingBox())!
    await page.mouse.move(x + 1, y + height / 2)
    await page.mouse.down()
    await page.mouse.move(x + width - 1, y + height / 2, { steps: 10 })
    await page.mouse.up()
    expect(await page.evaluate(() => getSelection()?.toString())).toBe(expected)
  }

  const link = page.getByRole('link', { name: 'Example', exact: true })
  const dragAllowed = await link.evaluate((element) => {
    const dragStart = () =>
      element.dispatchEvent(
        new DragEvent('dragstart', { bubbles: true, cancelable: true }),
      )
    const implicit = dragStart()
    element.setAttribute('draggable', 'true')
    return { implicit, explicit: dragStart() }
  })
  expect(dragAllowed).toEqual({ implicit: false, explicit: true })
})

test('pasting external text into a message keeps its editable blank lines on save', async ({ page }) => {
  await page.getByRole('button', { name: 'Start editing', exact: true }).click()
  const editor = page.getByTestId('message').locator('.ProseMirror')
  await expect(editor).toBeFocused()
  await editor.press('ControlOrMeta+a')
  const source = 'First line\ncontinued\n\nSecond paragraph\n\n\n\nThird paragraph'
  await pasteExternalText(editor, source.replaceAll('\n', '\r\n'))

  await expect(editor.locator('p:has(> br.ProseMirror-trailingBreak:only-child)'))
    .toHaveCount(4)
  await editor.press('ControlOrMeta+s')
  const saved = page.getByLabel('Saved message markdown')
  await expect.poll(() => saved.textContent()).toBe(source)
})

test('Paste reads the clipboard through the existing multiline paste handler', async ({ page }) => {
  const source = 'First line\ncontinued\n\nSecond paragraph'
  await page.addInitScript((text) => {
    Object.defineProperty(navigator, 'clipboard', {
      value: { readText: async () => text },
    })
  }, source)
  await page.reload()
  await page.getByRole('button', { name: 'Start editing', exact: true }).click()
  const editor = page.getByTestId('message').locator('.ProseMirror')
  await expect(editor).toBeFocused()
  await editor.press('ControlOrMeta+a')
  await editor.click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Paste', exact: true }).click()
  await expect(editor.locator('p:has(> br.ProseMirror-trailingBreak:only-child)'))
    .toHaveCount(1)
  await editor.press('ControlOrMeta+s')
  await expect
    .poll(() => page.getByLabel('Saved message markdown').textContent())
    .toBe(source)
})

test('plain HTTP uses clipboard commands and keeps the text when Cut fails', async ({ page }) => {
  await page.route('http://clipboard.test/**', async (route) => {
    const url = new URL(route.request().url())
    const response = await route.fetch({
      url: `http://127.0.0.1:4178${url.pathname}${url.search}`,
    })
    await route.fulfill({ response })
  })
  await page.addInitScript(() => {
    const execute = document.execCommand.bind(document)
    document.execCommand = (command) => {
      const state = document.body.dataset
      state.clipboardCommand = command
      if (command === 'paste' || state.rejectCopy) return false
      document.activeElement?.addEventListener(
        'copy',
        (event) => {
          state.copied = (event as ClipboardEvent).clipboardData?.getData(
            'text/plain',
          )
        },
        { once: true },
      )
      return execute(command)
    }
  })
  await page.goto('http://clipboard.test/?fixture=script-menus')
  expect(
    await page.evaluate(() => [isSecureContext, !!navigator.clipboard]),
  ).toEqual([false, false])

  const message = page.getByTestId('message')
  const body = page.locator('body')
  await message.click({ button: 'right' })
  await page
    .getByRole('menuitem', { name: 'Copy Message', exact: true })
    .click()
  await expect(body).toHaveAttribute('data-copied', 'Fixture text')

  await page.getByRole('button', { name: 'Start editing', exact: true }).click()
  const editor = message.locator('.ProseMirror')
  await expect(editor).toBeFocused()
  await editor.press('ControlOrMeta+a')
  await body.evaluate((el) => {
    el.dataset.rejectCopy = 'true'
  })
  await editor.click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Cut', exact: true }).click()
  await expect(
    page.getByText('Could not copy to the clipboard', { exact: true }),
  ).toBeVisible()
  await expect(editor).toHaveText('Fixture text')

  await body.evaluate((el) => {
    delete el.dataset.rejectCopy
    delete el.dataset.copied
  })
  await editor.click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Cut', exact: true }).click()
  await expect(body).toHaveAttribute('data-copied', 'Fixture text')
  await expect(editor).toHaveText('')

  await editor.click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Paste', exact: true }).click()
  await expect(body).toHaveAttribute('data-clipboard-command', 'paste')
  await expect(
    page.getByText('Press Ctrl+V or ⌘V to paste', { exact: true }),
  ).toBeVisible()
  await expect(editor).toBeFocused()
})
