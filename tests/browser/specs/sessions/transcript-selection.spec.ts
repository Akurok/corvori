import { expect, type Locator, test } from '@playwright/test'

async function wordPoint(paragraph: Locator, word: string, fraction = 0.5) {
  return paragraph.evaluate(async (element, { word, fraction }) => {
    await document.fonts.ready
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT)
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const start = node.textContent!.indexOf(word)
      if (start === -1) continue
      const range = document.createRange()
      range.setStart(node, start)
      range.setEnd(node, start + word.length)
      const { left, width, top, height } = range.getBoundingClientRect()
      return { x: left + width * fraction, y: top + height / 2 }
    }
    throw new Error(`Missing transcript word: ${word}`)
  }, { word, fraction })
}

test('selects the words under the pointer in a list with inline code', async ({ page }) => {
  await page.setViewportSize({ width: 1200, height: 850 })
  await page.goto(
    '/?fixture=notes&id=notes&keyboardEdit&selectionInlineCode&backgrounds',
  )
  const column = page.locator('.chat-transcript-column')
  await expect(column.locator('..')).toHaveCSS('opacity', '1')
  const paragraph = column.locator('.chat-markdown li p')
  const selection = () => page.evaluate(() => getSelection()?.toString())
  for (const word of ['returned', 'structured']) {
    const { x, y } = await wordPoint(paragraph, word)
    await page.mouse.dblclick(x, y)
    await expect.poll(selection).toBe(word)
  }

  const start = await wordPoint(paragraph, 'fileResults', 0)
  const end = await wordPoint(paragraph, 'objects', 1)
  const left = { x: start.x + 1, y: start.y }
  const right = { x: end.x - 1, y: end.y }
  for (const [from, to] of [[right, left], [left, right]] as const) {
    await page.mouse.click(from.x, from.y)
    await page.mouse.down()
    await page.mouse.move(to.x, to.y)
    await page.mouse.up()
    await expect.poll(selection).toBe(
      'fileResults: "structured" returned objects',
    )
  }
})

test('dragging over an overhanging avatar follows the message beside it', async ({ page }) => {
  await page.setViewportSize({ width: 1200, height: 850 })
  await page.route('**/avatar-*.svg', (route) => route.fulfill({
    contentType: 'image/svg+xml',
    body: '<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"/>',
  }))
  await page.goto(
    '/?fixture=notes&id=notes&backgrounds&selectionFooter&footerStart&liveAuthors',
  )
  const column = page.locator('.chat-transcript-column')
  await expect(column.locator('..')).toHaveCSS('opacity', '1')
  const rows = column.locator(
    '[data-message-id="keyboard-edit"][data-row-kind]',
  )
  const avatar = rows.locator('[data-slot="message-header"] img')
  await expect(avatar).toHaveCSS('opacity', '1')
  const body = rows.locator('.chat-markdown')
  const first = body.locator('p').first()
  const end = await wordPoint(first, 'message.', 1)
  const textPoint = { x: end.x - 1, y: end.y }
  const { x, y, width, height } = (await avatar.boundingBox())!
  const overhang = { x: x + width / 2, y: y + height - 4 }
  expect(overhang.y).toBeGreaterThan((await first.boundingBox())!.y)

  const selectionInParagraph = () => first.evaluate((paragraph) => {
    const selection = getSelection()
    if (
      paragraph.contains(selection?.anchorNode ?? null)
      && paragraph.contains(selection?.focusNode ?? null)
    ) {
      return selection?.toString()
    }
  })
  const drags = [[textPoint, overhang], [overhang, textPoint]] as const
  for (const [from, to] of drags) {
    await page.mouse.move(from.x, from.y)
    await page.mouse.down()
    await page.mouse.move(to.x, to.y, { steps: 12 })
    await page.mouse.up()
    await expect.poll(selectionInParagraph).toBe('Start of the message.')
  }

  const viewer = page.getByRole('dialog', { name: 'Media viewer' })
  await expect(viewer).toBeHidden()
  await avatar.click()
  await expect(viewer).toBeVisible()
})

test('dragging from or beside an avatar extends progressively into the message', async ({ page }) => {
  await page.setViewportSize({ width: 1200, height: 900 })
  await page.goto('/?fixture=notes&id=notes&selectionAvatarPath&backgrounds')
  const column = page.locator('.chat-transcript-column')
  await expect(column.locator('..')).toHaveCSS('opacity', '1')
  const rows = column.locator('[data-message-id="work"][data-row-kind]')
  const paragraphs = rows.locator('.chat-markdown > p')
  const first = paragraphs.first()
  const second = paragraphs.nth(1)
  const firstWords = 'First paragraph'
  const word = await wordPoint(first, firstWords, 1)
  const avatar =
    (await rows.locator('[data-slot="message-header"] [data-slot="avatar"]')
      .boundingBox())!
  const pane = (await page.locator('[data-slot="chat-layout"]').boundingBox())!
  const secondBox = (await second.boundingBox())!
  const gutter = {
    x: pane.x + pane.width - 15,
    y: secondBox.y + secondBox.height + 10,
  }
  const selection = () =>
    page.evaluate(() => getSelection()?.toString().trim().replace(/\s+/g, ' '))
  const expected = `${await first.innerText()} ${await second.innerText()}`

  const y = avatar.y + avatar.height / 2
  for (const x of [avatar.x + avatar.width / 2, avatar.x - 5]) {
    await page.mouse.move(x, y)
    await page.mouse.down()
    await page.mouse.move(x + 8, y + 3)
    await expect.poll(selection).toBe('')
    await page.mouse.move(word.x - 1, word.y, { steps: 8 })
    await expect.poll(selection).toBe(firstWords)
    await page.mouse.move(gutter.x, gutter.y, { steps: 20 })
    await expect.poll(selection).toBe(expected)
    await page.mouse.up()
    await expect.poll(selection).toBe(expected)
  }
})
