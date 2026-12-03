import { expect, type Locator, type Page, test } from '@playwright/test'

async function textPoint(block: Locator, edge: 'start' | 'end') {
  return block.evaluate((element, edge) => {
    const range = document.createRange()
    range.selectNodeContents(element)
    const rects = [...range.getClientRects()]
    const rect = edge === 'start' ? rects[0]! : rects.at(-1)!
    return {
      x: edge === 'start' ? rect.left + 1 : rect.right + 1,
      y: rect.top + rect.height / 2,
    }
  }, edge)
}

async function openSummary(page: Page) {
  await page.setViewportSize({ width: 1200, height: 950 })
  await page.goto(
    '/?fixture=notes&id=notes&compaction&backgrounds&selectionSummary',
  )
  const trigger = page.getByRole('button', { name: /^Summary\b/ })
  await trigger.click()
  const contentId = await trigger.getAttribute('aria-controls')
  await expect(page.locator(`[id="${contentId}"]`)).toHaveCSS('opacity', '1')
  const card = page.locator('[data-slot="summary-block"][data-open="true"]')
  const markdown = card.locator('.chat-markdown')
  const paragraphs = markdown.locator('> p')
  await expect(paragraphs.last()).toBeInViewport({ ratio: 0.9 })
  const previous = page.getByText('Content for before1', { exact: true })
  await expect(previous).toBeInViewport()
  await expect(page.locator('.chat-transcript-column').locator('..'))
    .toHaveCSS('opacity', '1')
  const selection = () =>
    page.evaluate(() => getSelection()?.toString().trim().replace(/\s+/g, ' '))
  return { card, markdown, paragraphs, previous, selection }
}

test('dragging between summary paragraphs stays in the summary', async ({ page }) => {
  const { card, paragraphs, selection } = await openSummary(page)
  const first = paragraphs.first()
  const second = paragraphs.nth(1)
  const start = await textPoint(first, 'start')
  const end = await textPoint(second, 'end')
  const firstBox = (await first.boundingBox())!
  const secondBox = (await second.boundingBox())!
  const cardBox = (await card.boundingBox())!
  const firstBottom = firstBox.y + firstBox.height
  const gap = { x: cardBox.x + 5, y: (firstBottom + secondBox.y) / 2 }
  const firstText = (await first.innerText()).replace(/\s+/g, ' ')
  const secondText = await second.innerText()

  await page.mouse.move(start.x, start.y)
  await page.mouse.down()
  await page.mouse.move(gap.x, gap.y, { steps: 10 })
  await page.mouse.up()
  await expect.poll(selection).toBe(firstText)

  await page.mouse.move(gap.x, gap.y)
  await page.mouse.down()
  await page.mouse.move(end.x, end.y, { steps: 10 })
  await expect.poll(selection).toBe(secondText)
  await page.mouse.move(start.x, start.y, { steps: 10 })
  await page.mouse.up()
  await expect.poll(selection).toBe(firstText)
})

test('dragging beside the summary selects its opening lines', async ({ page }) => {
  const summary = await openSummary(page)
  const { card, markdown, paragraphs, previous, selection } = summary
  const heading = markdown.getByRole('heading', { name: 'Goal and system' })
  const first = paragraphs.first()
  const from = await textPoint(previous, 'start')
  const top = await textPoint(heading, 'start')
  const firstLine = await textPoint(first, 'start')
  const end = await textPoint(first, 'end')
  const { x, width } = (await card.boundingBox())!
  const left = x - 8
  const right = x + width + 8
  const firstText = (await first.innerText()).replace(/\s+/g, ' ')

  await page.mouse.move(from.x, from.y)
  await page.mouse.down()
  await page.mouse.move(left, firstLine.y, { steps: 12 })
  await page.mouse.up()
  await expect.poll(selection).toBe('Content for before1 Goal and system')

  await page.mouse.move(left, top.y)
  await page.mouse.down()
  await page.mouse.move(end.x, end.y, { steps: 12 })
  await page.mouse.up()
  await expect.poll(selection).toBe(`Goal and system ${firstText}`)

  await page.mouse.click(end.x, end.y)
  await page.mouse.down()
  await page.mouse.move(left, top.y, { steps: 12 })
  await page.mouse.up()
  await expect.poll(selection).toBe(`Goal and system ${firstText}`)

  await page.mouse.move(right, top.y)
  await page.mouse.down()
  await page.mouse.move(end.x, end.y, { steps: 12 })
  await page.mouse.up()
  await expect.poll(selection).toBe(firstText)
})

test('double-click dragging preserves the whole heading word', async ({ page }) => {
  const { card, markdown, paragraphs, selection } = await openSummary(page)
  const heading = markdown.getByRole('heading', { name: 'Goal and system' })
  const word = await heading.evaluate(element => {
    const text = document.createTreeWalker(element, NodeFilter.SHOW_TEXT)
      .nextNode()!
    const range = document.createRange()
    range.setStart(text, 2)
    range.setEnd(text, 3)
    const { left, width, top, height } = range.getBoundingClientRect()
    return { x: left + width / 2, y: top + height / 2 }
  })
  const first = paragraphs.first()
  const end = await textPoint(first, 'end')
  const firstText = (await first.innerText()).replace(/\s+/g, ' ')
  const { x, width } = (await card.boundingBox())!

  await page.mouse.click(word.x, word.y)
  await page.mouse.down({ clickCount: 2 })
  await expect.poll(selection).toBe('Goal')
  await page.mouse.move(x + width - 5, end.y, { steps: 10 })
  await expect.poll(selection).toBe(`Goal and system ${firstText}`)
  await page.mouse.move(end.x, end.y, { steps: 10 })
  await page.mouse.up({ clickCount: 2 })
  await expect.poll(selection).toBe(`Goal and system ${firstText}`)
})

test('dragging by summary dividers stays in the summary', async ({ page }) => {
  const { card, markdown, paragraphs, selection } = await openSummary(page)
  const heading = markdown.getByRole('heading', { name: 'Goal and system' })
  const first = paragraphs.first()
  const last = paragraphs.last()
  const nextToDivider = (await heading.boundingBox())!
  const nextToRule = (await markdown.locator('hr').boundingBox())!
  const { x, width } = (await card.boundingBox())!

  const dividerStops = [
    [first, nextToDivider.y + nextToDivider.height - 1],
    [first, nextToDivider.y + nextToDivider.height + 2],
    [last, nextToRule.y + nextToRule.height / 2],
  ] as const
  for (const [paragraph, y] of dividerStops) {
    const end = await textPoint(paragraph, 'end')
    const expected = (await paragraph.innerText()).replace(/\s+/g, ' ')
    for (const side of [x + 5, x + width - 5]) {
      await page.mouse.click(end.x, end.y)
      await page.mouse.down()
      await page.mouse.move(side, y, { steps: 10 })
      await page.mouse.up()
      await expect.poll(selection).toBe(expected)
    }
  }
})
