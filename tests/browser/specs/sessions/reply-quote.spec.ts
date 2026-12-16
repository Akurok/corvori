import { expect, type Locator, type Page, test } from '@playwright/test'

const selectionFixture = '/?fixture=notes&id=notes&composer&selectedQuotes'
const excerptSlot = '[data-slot="reply-quote-excerpt"]'
const chipSlot = '[data-slot="reply-quote-chip"]'

async function rightClickText(page: Page, locator: Locator, offset = 0) {
  const { x, y } = await locator.evaluate((element, offset) => {
    const text = element.firstChild!
    const range = document.createRange()
    range.setStart(text, offset)
    range.setEnd(text, offset + 1)
    const rect = range.getBoundingClientRect()
    return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 }
  }, offset)
  await page.mouse.click(x, y, { button: 'right' })
}

async function addSelectedQuote(page: Page, start: number, end: number) {
  const paragraph = page.getByText('Start here, then finish later.', { exact: true })
  await expect(paragraph).toBeInViewport()
  await paragraph.evaluate((element, [start, end]) => {
    const text = element.firstChild!
    getSelection()!.setBaseAndExtent(text, start, text, end)
  }, [start, end])
  await rightClickText(page, paragraph)
  await page.getByRole('menuitem', { name: 'Quote', exact: true }).click()
}

async function addOtherMessageReply(page: Page) {
  const paragraph = page.getByText('Content for next-message', { exact: true })
  await expect(paragraph).toBeInViewport()
  await rightClickText(page, paragraph)
  await page.getByRole('menuitem', { name: 'Reply', exact: true }).click()
}

test('groups multiple excerpts and replies in one row above the sent message', async ({ page }) => {
  await page.goto(selectionFixture)
  const composer = page.locator('[data-slot="composer-reply"]')
  const chips = composer.locator(chipSlot)
  await addSelectedQuote(page, 0, 10)
  await expect(composer.locator('[data-slot="reply-quote"]')).toBeVisible()
  await addSelectedQuote(page, 17, 29)
  await expect(chips.locator(excerptSlot)).toHaveText(['Start here', 'finish later'])
  await chips.nth(1).getByRole('button', { name: /^(?!Remove).*finish later/ }).click()
  await expect(page.getByRole('dialog', { name: 'Reply preview' })).toContainText('finish later')
  await page.keyboard.press('Escape')
  await composer.getByRole('button', { name: /Remove reply.*finish later/ }).click()
  await expect(chips).toHaveCount(0)
  await expect(composer.locator('[data-slot="reply-quote"]')).toContainText('Start here')

  await addSelectedQuote(page, 17, 29)
  await addOtherMessageReply(page)
  const excerpts = ['Start here', 'finish later', 'Content for next-message']
  await expect(chips.locator(excerptSlot)).toHaveText(excerpts)
  const editor = page.locator('[data-slot="editor"]')
  await editor.fill('Reply to three references')
  await page.reload()
  await expect(editor).toHaveText('Reply to three references')
  await expect(chips.locator(excerptSlot)).toHaveText(excerpts)
  await page.getByRole('button', { name: 'Send', exact: true }).click()

  const sent = page.locator('[data-row-kind="reply"][data-message-id^="sent-"]')
  await expect(sent).toHaveCount(1)
  await expect(sent.locator(chipSlot).locator(excerptSlot)).toHaveText(excerpts)
  await expect(sent.getByRole('button', { name: /Remove reply/ })).toHaveCount(0)
  await sent.getByRole('button', { name: /Content for next-message/ }).click()
  await expect(page).toHaveURL(/message=next-message&messageSegment=0&messagePart=0/)
  await sent.getByRole('button', { name: /finish later/ }).click()
  await expect(page).toHaveURL(/message=quote-source&messageSegment=1&messagePart=0/)
})

test('restores every reference with the draft when the send fails', async ({ page }) => {
  await page.goto(`${selectionFixture}&rejectFirstQuoteSend`)
  await addSelectedQuote(page, 0, 10)
  await addOtherMessageReply(page)
  const chips = page.locator('[data-slot="composer-reply"]').locator(chipSlot)
  const editor = page.locator('[data-slot="editor"]')
  const send = page.getByRole('button', { name: 'Send', exact: true })
  const excerpts = ['Start here', 'Content for next-message']
  await editor.fill('Send these together')
  await send.click()
  await expect(page.locator('body')).toHaveAttribute('data-quote-send-rejected', 'true')
  await expect(editor).toHaveText('Send these together')
  await expect(chips.locator(excerptSlot)).toHaveText(excerpts)

  await send.click()
  const sent = page.locator('[data-row-kind="reply"][data-message-id^="sent-"]')
  await expect(sent.locator(chipSlot).locator(excerptSlot)).toHaveText(excerpts)
  await expect(chips).toHaveCount(0)
})

test('quotes only the highlighted words across inline formatting', async ({ page }) => {
  await page.goto(selectionFixture)
  const bold = page.getByText('selected', { exact: true })
  await expect(bold).toBeInViewport()
  await bold.evaluate(element => {
    getSelection()!.setBaseAndExtent(element.firstChild!, 0, element.nextSibling!, 6)
  })

  await rightClickText(page, bold, 2)
  const menu = page.getByRole('menu')
  await expect(menu.getByRole('menuitem', { name: 'Reply', exact: true })).toHaveCount(0)
  const quote = menu.getByRole('menuitem', { name: 'Quote', exact: true })
  await expect(quote).toBeVisible()
  const highlight = page.locator('[data-slot="message-text-highlight"]')
  await expect(highlight).toHaveCount(1)
  await expect(highlight).toBeVisible()
  const selected = await bold.evaluate(element => {
    const range = document.createRange()
    range.setStart(element.firstChild!, 0)
    range.setEnd(element.nextSibling!, 6)
    const { x, y, width, height } = range.getBoundingClientRect()
    return { x, y, width, height }
  })
  const bounds = (await highlight.boundingBox())!
  // WebKit can round the CSS overlay and the DOM range to different subpixels.
  expect(bounds.x).toBeCloseTo(selected.x - 3, 1)
  expect(bounds.y).toBeCloseTo(selected.y - 1, 1)
  expect(bounds.width).toBeCloseTo(selected.width + 6, 1)
  expect(bounds.height).toBeCloseTo(selected.height + 2, 1)
  await expect(page.locator('[data-slot="message-highlight"]')).toHaveCount(0)

  await page.keyboard.press('Escape')
  await expect(highlight).toHaveCount(0)
  await rightClickText(page, bold, 2)
  await quote.click()
  await expect(highlight).toHaveCount(0)
  const preview = page.locator('[data-slot="composer-reply"]')
  await expect(preview.locator(excerptSlot)).toHaveText('selected words')
  await expect(page.locator('[data-slot="editor"]')).toBeFocused()
  await preview.getByRole('button', { name: 'Cancel reply' }).click()
  await expect(preview).toHaveCount(0)
})

test('highlights a backward selection across a wrapped Markdown quote', async ({ page }) => {
  await page.setViewportSize({ width: 800, height: 900 })
  await page.goto(`${selectionFixture}&wrappedInlineQuote`)
  const first = page.getByText(/^But Alice, dredging up/)
  const last = page.getByText(/^The flamingos stopped/)
  await expect(first.locator('.quoted')).toBeVisible()
  await expect(last).toBeInViewport()

  const selection = await first.evaluate(async (first) => {
    await document.fonts.ready
    const last = first.nextElementSibling!
    const start = first.firstChild!
    const end = last.firstChild!
    const endOffset = 'The flamingos stopped mid-stride.'.length
    const range = document.createRange()
    range.setStart(start, 4)
    range.setEnd(end, endOffset)
    const lines = new Set(
      Array.from(range.getClientRects())
        .filter((rect) => rect.width && rect.height)
        .map((rect) => rect.top),
    )
    const text = range.toString().trim()
    const firstLetter = range.cloneRange()
    firstLetter.setEnd(start, 5)
    const lastLetter = range.cloneRange()
    lastLetter.setStart(end, endOffset - 1)
    const head = firstLetter.getBoundingClientRect()
    const tail = lastLetter.getBoundingClientRect()
    return {
      count: lines.size,
      text,
      top: head.top,
      from: { x: tail.right - 0.5, y: tail.top + tail.height / 2 },
      to: { x: head.left + 0.5, y: head.top + head.height / 2 },
    }
  })
  expect(selection.count).toBeGreaterThan(3)
  const normalize = (text: string) => text.replace(/\s+/g, ' ')
  await page.mouse.move(selection.from.x, selection.from.y)
  await page.mouse.down()
  await page.mouse.move(selection.to.x, selection.to.y, { steps: 12 })
  await page.mouse.up()
  await expect.poll(async () => normalize(await page.evaluate(() => getSelection()!.toString())))
    .toBe(normalize(selection.text))

  await rightClickText(page, first, 6)
  const highlights = page.locator('[data-slot="message-text-highlight"]')
  await expect(highlights).toHaveCount(selection.count)
  const top = await highlights.evaluateAll((elements) =>
    Math.min(...elements.map((element) => element.getBoundingClientRect().top))
  )
  expect(top).toBeCloseTo(selection.top - 1)

  await page.getByRole('menuitem', { name: 'Quote', exact: true }).click()
  const excerpt = page.locator('[data-slot="composer-reply"]').locator(excerptSlot)
  await expect.poll(async () => normalize(await excerpt.innerText()))
    .toBe(normalize(selection.text))
})

test('previews a selection in the composer and sent message and jumps to the first block', async ({ page }) => {
  await page.goto(selectionFixture)
  const second = page.getByText('Start here, then finish later.', { exact: true })
  await expect(second).toBeInViewport()
  await second.evaluate(element => {
    const before = document.querySelector('[data-quote-part="0:0"] p:last-child')!
    getSelection()!.setBaseAndExtent(element.firstChild!, 10, before.firstChild!, 5)
  })

  await rightClickText(page, second, 2)
  await expect(page.locator('[data-slot="message-text-highlight"]')).toHaveCount(2)
  await page.getByRole('menuitem', { name: 'Quote', exact: true }).click()
  const expected = 'paragraph before the boundary.\n\nStart here'
  const composer = page.locator('[data-slot="composer-reply"]')
  const preview = page.getByRole('dialog', { name: 'Reply preview' })
  const editor = page.locator('[data-slot="editor"]')
  await expect.poll(() => composer.locator(excerptSlot).textContent()).toBe(expected)
  await expect(editor).toBeFocused()
  await composer.getByRole('button', { name: /paragraph before the boundary/ }).press('Enter')
  await expect(preview).toBeVisible()
  await expect.poll(() => preview.locator(excerptSlot).textContent()).toBe(expected)
  expect((await preview.boundingBox())!.width).toBeLessThanOrEqual(384)
  await page.keyboard.press('Escape')
  await expect(preview).toBeHidden()
  await editor.fill('Reply to the highlighted text')
  await page.getByRole('button', { name: 'Send', exact: true }).click()

  const sent = page.locator('[data-row-kind="reply"][data-message-id^="sent-"]')
  await expect.poll(() => sent.locator(excerptSlot).textContent()).toBe(expected)
  await expect(sent.locator('[data-slot="reply-attachment-thumbnail"]')).toHaveCount(0)
  await page.setViewportSize({ width: 360, height: 720 })
  await sent.getByRole('button', { name: /paragraph before the boundary/ }).click()
  await expect.poll(() => preview.locator(excerptSlot).textContent()).toBe(expected)
  expect((await preview.boundingBox())!.width).toBeLessThan(360)
  await preview.getByRole('button', { name: 'Jump to message' }).click()
  await expect(page).toHaveURL(/message=quote-source&messageSegment=0&messagePart=0/)
  await expect(page.locator('[data-slot="message-highlight"]')).toBeVisible()
})

test('quotes a selection from anywhere on the same message', async ({ page }) => {
  await page.goto(selectionFixture)
  const paragraph = page.getByText('Start here, then finish later.', { exact: true })
  const otherBlock = page.getByText('Last paragraph before the boundary.', { exact: true })
  await expect(paragraph).toBeInViewport()

  const menu = page.getByRole('menu')
  const quote = menu.getByRole('menuitem', { name: 'Quote', exact: true })
  const reply = menu.getByRole('menuitem', { name: 'Reply', exact: true })
  for (const [target, offset] of [[paragraph, 20], [otherBlock, 2]] as const) {
    await paragraph.evaluate(element => {
      getSelection()!.setBaseAndExtent(element.firstChild!, 0, element.firstChild!, 10)
    })
    await rightClickText(page, target, offset)
    await expect(quote).toBeVisible()
    await expect(reply).toHaveCount(0)
    await page.keyboard.press('Escape')
  }

  await paragraph.evaluate(element => {
    getSelection()!.setBaseAndExtent(element.firstChild!, 0, element.firstChild!, 10)
  })
  await rightClickText(page, otherBlock, 2)
  await quote.click()
  const preview = page.locator('[data-slot="composer-reply"]')
  await expect(preview.locator(excerptSlot)).toHaveText('Start here')
})

test('uses Reply for another message’s selection, a cross-message selection, or no selection', async ({ page }) => {
  await page.goto(selectionFixture)
  const paragraph = page.getByText('Start here, then finish later.', { exact: true })
  await expect(paragraph).toBeInViewport()

  const reply = page.getByRole('menuitem', { name: 'Reply', exact: true })
  const quote = page.getByRole('menuitem', { name: 'Quote', exact: true })
  await paragraph.evaluate(element => {
    getSelection()!.setBaseAndExtent(element.firstChild!, 0, element.firstChild!, 10)
  })
  await rightClickText(page, page.getByText('Content for next-message', { exact: true }), 2)
  await expect(reply).toBeVisible()
  await expect(quote).toHaveCount(0)
  await page.keyboard.press('Escape')

  await paragraph.evaluate(element => {
    const next = document.querySelector(
      '[data-slot="message-row"][data-message-id="next-message"] p',
    )!
    getSelection()!.setBaseAndExtent(element.firstChild!, 0, next.firstChild!, 7)
  })
  await rightClickText(page, paragraph, 2)
  await expect(reply).toBeVisible()
  await expect(quote).toHaveCount(0)
  await page.keyboard.press('Escape')

  await page.evaluate(() => getSelection()?.removeAllRanges())
  await rightClickText(page, paragraph, 2)
  await expect(reply).toBeVisible()
  await expect(quote).toHaveCount(0)
  await expect(page.locator('[data-slot="message-highlight"]')).toBeVisible()
  await expect(page.locator('[data-slot="message-text-highlight"]')).toHaveCount(0)
})

test('reply quotes jump to their exact text block across loaded windows', async ({
  page,
}) => {
  await page.goto('/?fixture=message-pagination&replies')
  await expect(page.locator('main')).toHaveAttribute(
    'data-position-ready',
    'true',
  )
  await page.clock.install()

  const highlight = page.locator('[data-slot="message-highlight"]')
  for (const segmentIndex of [4, 1, 4]) {
    await page
      .locator('[data-slot="reply-quote"]')
      .filter({
        hasText: `Quoted text in segment ${segmentIndex}`,
      })
      .click()
    await page.getByRole('dialog', { name: 'Reply preview' })
      .getByRole('button', { name: 'Jump to message' }).click()

    const block = page.locator('article').filter({
      hasText: `Quoted text in segment ${segmentIndex}`,
    })
    await expect(block).toBeVisible()
    await expect
      .poll(() =>
        block.evaluate((element) =>
          Math.round(
            element.closest('[data-row-key]')!.getBoundingClientRect().top,
          ),
        ),
      )
      .toBe(64)
    await expect(highlight).toBeVisible()
    // After the jump, wait for the virtualized transcript to receive clicks again.
    await expect
      .poll(() =>
        block.evaluate((element) => {
          const { x, y, width, height } = element.getBoundingClientRect()
          return element.contains(
            document.elementFromPoint(x + width / 2, y + height / 2),
          )
        }),
      )
      .toBe(true)
    await block.click()
  }

  await page.clock.runFor(2000)
  await expect(highlight).toBeVisible()

  const lastBlock = page
    .locator('article')
    .filter({ hasText: 'Quoted text in segment 4' })
  const scrollDeltas = await lastBlock.evaluate((block) => {
    const overlay = document.querySelector('[data-slot="message-highlight"]')!
    const blockTop = block.getBoundingClientRect().top
    const overlayTop = overlay.getBoundingClientRect().top

    window.scrollBy({ top: 48, behavior: 'instant' })

    return {
      block: block.getBoundingClientRect().top - blockTop,
      highlight: overlay.getBoundingClientRect().top - overlayTop,
    }
  })
  expect(scrollDeltas).toEqual({ block: -48, highlight: -48 })
})

const editFixture = '/?fixture=notes&id=notes&replyQuoteEditing'

test('keeps the reply quote with the composer draft across reloads', async ({ page }) => {
  await page.goto(`${editFixture}&composer`)
  const source = page.locator('[data-row-kind="group"][data-message-id="answer"]')
  const editor = page.locator('[data-slot="chat-box"] [contenteditable="true"]')
  const preview = page.locator('[data-slot="composer-reply"]')
  const replyToSource = async () => {
    await source.click({ button: 'right' })
    await page.getByRole('menuitem', { name: 'Reply', exact: true }).click()
    await expect(preview).toContainText('Content for answer')
  }

  await replyToSource()
  await page.reload()
  await expect(preview).toContainText('Content for answer')
  await expect(editor).toHaveText('')

  await editor.fill('A reply in progress')
  await page.reload()
  await expect(editor).toHaveText('A reply in progress')
  await expect(preview).toContainText('Content for answer')

  await preview.getByRole('button', { name: 'Cancel reply' }).click()
  await page.reload()
  await expect(editor).toHaveText('A reply in progress')
  await expect(preview).toHaveCount(0)

  await replyToSource()
  await page.getByRole('button', { name: 'Send', exact: true }).click()
  await expect(page.locator('[data-row-kind="reply"][data-message-id^="sent-"]'))
    .toContainText('Content for answer')
  await page.reload()
  await expect(editor).toHaveText('')
  await expect(preview).toHaveCount(0)
})

function replyQuoteRow(page: Page) {
  return page.locator('[data-row-kind="reply"][data-message-id="reply"]')
}

async function editMessage(page: Page, id: 'answer' | 'reply') {
  const content = page.locator(
    `[data-row-kind="group"][data-message-id="${id}"]`,
  )
  await content.click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Edit Message' }).click()
  return content.locator('[data-slot="editor"]')
}

test('disables Reply while another message is being edited', async ({
  page,
}) => {
  await page.goto(editFixture)
  const answer = page.locator(
    '[data-row-kind="group"][data-message-id="answer"]',
  )
  const reply = page.getByRole('menuitem', { name: 'Reply', exact: true })

  await editMessage(page, 'reply')
  await answer.click({ button: 'right' })
  await expect(reply).toBeDisabled()

  await page.getByRole('button', { name: 'Cancel edit' }).click()
  await answer.click({ button: 'right' })
  await expect(reply).toBeEnabled()
})

test('removes a reply quote in the draft and restores it on Escape or Cancel', async ({
  page,
}) => {
  await page.goto(editFixture)
  const quote = replyQuoteRow(page)
  const remove = quote.getByRole('button', { name: 'Remove reply quote' })
  await expect(quote).toContainText('Content for answer')
  await expect(remove).toHaveCount(0)

  const editor = await editMessage(page, 'reply')
  await expect(editor).toBeVisible()
  await remove.focus()
  await remove.press('Enter')
  await expect(quote).toHaveCount(0)
  await expect(editor).toBeFocused()
  await expect(page.locator('[data-slot="message-highlight"]')).toHaveCount(0)
  await page.keyboard.press('Escape')
  await expect(quote).toContainText('Content for answer')
  await expect(remove).toHaveCount(0)

  await editMessage(page, 'reply')
  await remove.click()
  await expect(quote).toHaveCount(0)
  await page.getByRole('button', { name: 'Cancel edit' }).click()
  await expect(quote).toBeVisible()
})

test('saves quote removal from the toolbar and when switching edits', async ({
  page,
}) => {
  await page.goto(editFixture)
  const quote = replyQuoteRow(page)
  const remove = quote.getByRole('button', { name: 'Remove reply quote' })
  const cancel = page.getByRole('button', { name: 'Cancel edit' })

  await editMessage(page, 'reply')
  await remove.click()
  const answerEditor = await editMessage(page, 'answer')
  await page
    .getByRole('alertdialog')
    .getByRole('button', { name: 'Discard' })
    .click()
  await expect(answerEditor).toBeVisible()
  await expect(quote).toBeVisible()
  await expect(remove).toHaveCount(0)
  await cancel.click()

  await editMessage(page, 'reply')
  await remove.click()
  await editMessage(page, 'answer')
  await page
    .getByRole('alertdialog')
    .getByRole('button', { name: 'Save' })
    .click()
  await expect(answerEditor).toBeVisible()
  await expect(quote).toHaveCount(0)
  await expect(
    page.getByText('Content for reply', { exact: true }),
  ).toBeVisible()

  await page.reload()
  const replyEditor = await editMessage(page, 'reply')
  await replyEditor.fill('Edited reply')
  await remove.click()
  await page.getByRole('button', { name: 'Save edit' }).click()
  await expect(quote).toHaveCount(0)
  await expect(page.getByText('Edited reply', { exact: true })).toBeVisible()
})

test('restores the reply quote and reports a rejected save', async ({
  page,
}) => {
  await page.goto(`${editFixture}&rejectQuoteRemoval`)
  const quote = replyQuoteRow(page)
  await editMessage(page, 'reply')
  await quote.getByRole('button', { name: 'Remove reply quote' }).click()
  await expect(quote).toHaveCount(0)
  await page.getByRole('button', { name: 'Save edit' }).click()
  await expect(quote).toContainText('Content for answer')
  await expect(page.getByText('Quote removal rejected')).toBeVisible()
})

test('saving a cleared reply removes its transcript rows', async ({ page }) => {
  await page.goto(editFixture)
  await expect(replyQuoteRow(page)).toBeVisible()
  const composer = page.locator('[data-slot="chat-box"] .ProseMirror')
  await composer.click()
  await page.keyboard.press('ArrowUp')

  const rows = page.locator('[data-row-key][data-message-id="reply"]')
  const editor = rows.locator('.ProseMirror')
  await expect(editor).toBeFocused()
  await editor.fill('')
  await page.getByRole('button', { name: 'Save edit' }).click()

  await expect(rows).toHaveCount(0)
  await expect(page.getByText('Content for answer', { exact: true }))
    .toBeVisible()
})

test('message links replay on Forward and direct open and Back restores the origin', async ({
  page,
  context,
}) => {
  const source = '/?fixture=message-pagination&replies'
  await page.goto(source)
  await expect(page.locator('main')).toHaveAttribute(
    'data-position-ready',
    'true',
  )
  await page.evaluate(() => window.scrollTo(0, 130))
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(130)
  const origin = await page.evaluate(() => window.scrollY)
  const quote = page.getByRole('button', { name: /Quoted text in segment 1/ })
  await quote.click()
  const preview = page.getByRole('dialog', { name: 'Reply preview' })
  await expect(preview).toBeVisible()
  expect(await page.evaluate(() => window.scrollY)).toBe(origin)
  await preview.getByRole('button', { name: 'Jump to message' }).click()
  await expect(page).toHaveURL(/message=m1&messageSegment=1&messagePart=2/)
  const destination = page.url()
  const target = page.locator('article').filter({
    hasText: 'Quoted text in segment 1',
  })
  await expect(target).toBeInViewport()

  await page.goBack()
  await expect(page).toHaveURL(source)
  await expect
    .poll(() => page.evaluate(() => window.scrollY))
    .toBeCloseTo(origin, 0)
  await page.goForward()
  await expect(target).toBeInViewport()
  await page.reload()
  await expect(target).toBeInViewport()

  const copied = await context.newPage()
  await copied.goto(destination)
  await expect(
    copied.locator('article').filter({ hasText: 'Quoted text in segment 1' }),
  ).toBeInViewport()
})

test('drops an unavailable message target and accepts legacy shell links', async ({
  page,
}) => {
  const source = '/?fixture=message-pagination&replies&id=pagination'
  await page.goto(source + '&message=missing-message')
  await expect(page).toHaveURL(/replies=?&id=pagination$/)
  await page.goto(
    source + '&shellMessage=m1&shellCall=removed-call&shellSegment=4',
  )
  await expect(
    page.locator('article').filter({ hasText: 'Quoted text in segment 4' }),
  ).toBeInViewport()
})
