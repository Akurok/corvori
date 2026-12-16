import type { Locator } from '@playwright/test'
import { expect, test } from '@playwright/test'

const bullets = ['First bullet', 'Nested bullet', 'Last bullet']
const lines = [
  'Before the table',
  'After the table',
  'Next paragraph',
  'Soft break',
  ...bullets,
  'After the list',
]
const markdown = [
  lines[0],
  '| Name | Value |\n| --- | --- |\n| Sample | Example |',
  `**${lines[1]}**`,
  `${lines[2]}\n${lines[3]}`,
  `- ${bullets[0]}\n  - ${bullets[1]}\n- ${bullets[2]}`,
  lines.at(-1),
].join('\n\n')

async function measureLayout(message: Locator) {
  return message.evaluate(async (block, lines) => {
    await document.fonts.ready
    const origin = block.getBoundingClientRect().top
    const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT)
    const tops: number[] = []

    for (const line of lines) {
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const start = node.textContent?.indexOf(line) ?? -1
        if (start < 0) continue
        const range = document.createRange()
        range.setStart(node, start)
        range.setEnd(node, start + line.length)
        tops.push(range.getBoundingClientRect().top - origin)
        break
      }
    }

    const table = block.querySelector('table')!.getBoundingClientRect()
    return { tops, tableTop: table.top - origin, tableHeight: table.height }
  }, lines)
}

test('message edit mode matches the viewed paragraph, list, and table spacing', async ({
  page,
}) => {
  await page.goto(
    `/?fixture=script-menus&message=${encodeURIComponent(markdown)}`,
  )
  const message = page.locator('[data-slot="text-block"]')
  await expect(message.locator('table')).toBeVisible()
  const viewed = await measureLayout(message)
  expect(viewed.tops).toHaveLength(lines.length)

  await page.getByRole('button', { name: 'Start editing' }).click()
  await expect(message.locator('.ProseMirror')).toBeFocused()
  const edited = await measureLayout(message)

  expect(edited.tops).toHaveLength(lines.length)
  for (const [index, top] of viewed.tops.entries()) {
    expect(edited.tops[index], lines[index]).toBeCloseTo(top, 0)
  }
  expect(edited.tableTop).toBeCloseTo(viewed.tableTop, 0)
  expect(edited.tableHeight).toBeCloseTo(viewed.tableHeight, 0)
})

test('message quotes end on the next unprefixed line', async ({ page }) => {
  const source = '>First quoted line\n> Second quoted line\nOutside the quote'
  await page.goto(
    `/?fixture=script-menus&message=${encodeURIComponent(source)}`,
  )
  const message = page.locator('[data-slot="text-block"]')
  const outside = message.locator('blockquote + p')
  await expect(outside).toHaveText('Outside the quote')
  await expect(message.locator('blockquote')).toContainText(
    'Second quoted line',
  )

  await page.getByRole('button', { name: 'Start editing' }).click()
  await expect(outside).toHaveText('Outside the quote')
  await expect(message.locator('blockquote')).toContainText(
    'Second quoted line',
  )
})

test('saving a message keeps the blank line before a list deleted', async ({ page }) => {
  const source = 'Intro\n\n- First\n- Second'
  const fixture = (text: string) => `/?fixture=script-menus&message=${encodeURIComponent(text)}`
  await page.goto(fixture(source))
  const message = page.locator('[data-slot="text-block"]')
  const list = message.getByRole('list')
  const listTop = () =>
    list.evaluate(async (element) => {
      await document.fonts.ready
      return element.getBoundingClientRect().top
        - element.closest('[data-slot="text-block"]')!.getBoundingClientRect().top
    })
  const withBlankLine = await listTop()

  const startEditing = page.getByRole('button', { name: 'Start editing' })
  await startEditing.click()
  const editor = message.locator('.ProseMirror')
  const paragraphs = editor.locator(':scope > p')
  await expect(paragraphs).toHaveCount(2)
  await paragraphs.last().click()
  await page.keyboard.press('Backspace')
  await expect(paragraphs).toHaveCount(1)
  const withoutBlankLine = await listTop()
  expect(withoutBlankLine).toBeLessThan(withBlankLine)

  await editor.press('ControlOrMeta+s')
  const saved = page.getByLabel('Saved message markdown')
  const expected = 'Intro\n- First\n- Second'
  await expect.poll(() => saved.textContent()).toBe(expected)
  await page.goto(fixture((await saved.textContent())!))
  expect(await listTop()).toBeCloseTo(withoutBlankLine, 0)
  await startEditing.click()
  await expect(paragraphs).toHaveCount(1)
})

test('message edit mode matches the viewed spacing around headings', async ({ page }) => {
  for (const separator of ['\n', '\n\n']) {
    const source = ['Intro', '## Heading', 'Body'].join(separator)
    await page.goto(
      `/?fixture=script-menus&message=${encodeURIComponent(source)}`,
    )
    const message = page.locator('[data-slot="text-block"]')
    const measure = () => message.evaluate(async (element) => {
      await document.fonts.ready
      const top = element.querySelector('p')!.getBoundingClientRect().top
      return [...element.querySelectorAll('h2, p')]
        .filter((node) => node.textContent)
        .map((node) => node.getBoundingClientRect().top - top)
    })
    const viewed = await measure()

    await page.getByRole('button', { name: 'Start editing' }).click()
    await expect(message.locator('.ProseMirror')).toBeFocused()
    const edited = await measure()
    expect(viewed).toHaveLength(3)
    expect(edited).toHaveLength(viewed.length)
    for (const [index, top] of viewed.entries()) {
      expect(edited[index]).toBeCloseTo(top, 0)
    }
  }
})

test('quoted code has the same row spacing as standalone code', async ({
  page,
}) => {
  const code = ['```ts', 'const one = 1', '', 'const two = 2', '```']
  const source = [...code, '', ...code.map((line) => `> ${line}`)].join('\n')
  await page.goto(
    `/?fixture=script-menus&message=${encodeURIComponent(source)}`,
  )
  const message = page.locator('[data-slot="text-block"]')
  const height = (code: Locator) =>
    code.evaluate((element) => element.getBoundingClientRect().height)
  const viewed = message.locator('[data-slot="code-surface"] pre')
  await expect(viewed).toHaveCount(2)
  for (const block of await viewed.all()) {
    await expect(block.locator('.line')).toHaveCount(3)
  }
  const viewedHeight = await height(viewed.first())
  expect(await height(viewed.last())).toBeCloseTo(viewedHeight, 0)

  await page.getByRole('button', { name: 'Start editing' }).click()
  const edited = message.locator('.ProseMirror pre')
  await expect(edited).toHaveCount(2)
  const editedHeight = await height(edited.first())
  expect(await height(edited.last())).toBeCloseTo(editedHeight, 0)
})

test('typing on a blank line after a heading keeps the next paragraph in place', async ({
  page,
}) => {
  await page.goto('/?fixture=script-menus&message=%23%23%20First%0A%0ASecond')
  await page.getByRole('button', { name: 'Start editing' }).click()
  const editor = page.locator('[data-slot="text-block"] .ProseMirror')
  await expect(editor).toBeFocused()
  await page.evaluate(() => document.fonts.ready)

  const second = editor.getByText('Second', { exact: true })
  const secondTop = () =>
    second.evaluate((line) =>
      line.getBoundingClientRect().top
        - line.closest('.ProseMirror')!.getBoundingClientRect().top
    )
  const initialTop = await secondTop()

  const blankLine = await editor
    .locator('p:has(> br.ProseMirror-trailingBreak:only-child)')
    .evaluate((line) => {
      const { x, y, height } = line.getBoundingClientRect()
      return { x, y: y + height / 2 }
    })
  await page.mouse.click(blankLine.x + 2, blankLine.y)
  await page.keyboard.insertText('Inserted')
  await expect(editor.getByText('Inserted', { exact: true })).toBeVisible()
  expect(await secondTop()).toBeCloseTo(initialTop, 0)
  await editor.press('ControlOrMeta+z')
  await expect(editor.getByText('Inserted', { exact: true })).toHaveCount(0)
  expect(await secondTop()).toBeCloseTo(initialTop, 0)
  await page.keyboard.insertText('Inserted')
  await editor.press('ControlOrMeta+s')

  const saved = page.getByLabel('Saved message markdown')
  await expect.poll(() => saved.textContent()).toBe('## First\nInserted\nSecond')
})

for (const source of ['test', 'Earlier\n\ntest']) {
  test(`successive blank lines keep their height after ${JSON.stringify(source)}`, async ({ page }) => {
    await page.goto(
      `/?fixture=script-menus&message=${encodeURIComponent(source)}`,
    )
    await page.getByRole('button', { name: 'Start editing' }).click()
    const editor = page.locator('[data-slot="text-block"] .ProseMirror')
    await expect(editor).toBeFocused()
    await page.evaluate(() => document.fonts.ready)
    const lastLine = editor.getByText('test', { exact: true })
    await lastLine.click()
    await editor.press('End')

    const { lineHeight, lineTop } = await lastLine.evaluate((element) => {
      const origin = element.closest('.ProseMirror')!.getBoundingClientRect()
      return {
        lineHeight: parseFloat(getComputedStyle(element).lineHeight),
        lineTop: element.getBoundingClientRect().top - origin.top,
      }
    })
    const height = () =>
      editor.evaluate(
        (element) => element.getBoundingClientRect().height,
      )
    const caretTop = () =>
      editor.evaluate((element) => {
        const anchor = getSelection()?.anchorNode
        const line = anchor instanceof Element ? anchor : anchor?.parentElement
        return line?.closest('p')!.getBoundingClientRect().top as number
          - element.getBoundingClientRect().top
      })
    const initialHeight = await height()
    for (let count = 1; count <= 3; count++) {
      await editor.press('Enter')
      expect(await height()).toBeCloseTo(initialHeight + count * lineHeight, 0)
      await expect.poll(caretTop).toBeCloseTo(lineTop + count * lineHeight, 0)
    }

    await page.keyboard.press('ArrowUp')
    const middleBlankTop = lineTop + 2 * lineHeight
    await expect.poll(caretTop).toBeCloseTo(middleBlankTop, 0)
    await page.keyboard.insertText('New text')
    await expect.poll(caretTop).toBeCloseTo(middleBlankTop, 0)
    expect(await height()).toBeCloseTo(initialHeight + 3 * lineHeight, 0)
    await editor.press('ControlOrMeta+s')
    const saved = page.getByLabel('Saved message markdown')
    await expect.poll(() => saved.textContent()).toBe(`${source}\n\nNew text`)
  })
}

test('preserves the caret and selection when scrolling away from an edited message', async ({
  page,
}) => {
  await page.goto('/?fixture=notes&id=notes&editHistory&intoView')
  const latest = page.getByText('Content for history31', { exact: true })
  await expect(latest).toBeInViewport()
  const column = page.locator('.chat-transcript-column')
  await expect(column.locator('..')).toHaveCSS('opacity', '1')
  await page.keyboard.press('Alt+Home')

  const message = page.locator(
    '[data-row-kind="group"][data-message-id="history2"]',
  )
  const text = 'Content for history2'
  const line = message.getByText(text, { exact: true })
  await expect(line).toBeInViewport()
  await line.click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Edit Message' }).click()
  const editor = message.locator('[data-slot="editor"]')
  await expect(editor).toBeFocused()
  await page.evaluate(() => window.scrollBy(0, 50))

  const editedLine = editor.getByText(text, { exact: true })
  const select = (focusOffset: number) =>
    editedLine.evaluate((line, offset) => {
      const node = line.firstChild!
      document.getSelection()!.setBaseAndExtent(node, 2, node, offset)
    }, focusOffset)
  const selection = () =>
    editor.evaluate(() => {
      const current = document.getSelection()!
      return {
        anchor: current.anchorNode?.textContent,
        anchorOffset: current.anchorOffset,
        focus: current.focusNode?.textContent,
        focusOffset: current.focusOffset,
      }
    })

  for (const focusOffset of [2, 8]) {
    await select(focusOffset)
    const before = await page.evaluate(() => window.scrollY)
    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight))
    await expect(latest).toBeInViewport()
    await expect(editor).toHaveCount(1)
    await expect(editor).not.toBeInViewport()

    await page.evaluate((scrollY) => window.scrollTo(0, scrollY), before)
    await expect(editedLine).toBeInViewport()
    await expect(editor).toBeFocused()
    expect(await selection()).toEqual({
      anchor: text,
      anchorOffset: 2,
      focus: text,
      focusOffset,
    })
    expect(await page.evaluate(() => window.scrollY)).toBeCloseTo(before, 0)
  }

  await page.getByRole('button', { name: 'Cancel edit' }).click()
  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight))
  await expect(latest).toBeInViewport()
  await expect(message).toHaveCount(0)
})

test('messages show editable link destinations and disable navigation during editing', async ({
  page,
}) => {
  const source =
    'See [Museum](https://example.com/old) and <a href="https://example.com/html">HTML link</a>.'
  await page.goto(
    `/?fixture=script-menus&message=${encodeURIComponent(source)}`,
  )
  const message = page.locator('[data-slot="text-block"]')
  await expect(message.getByRole('link', { name: 'Museum' })).toHaveAttribute(
    'href',
    'https://example.com/old',
  )

  await page.getByRole('button', { name: 'Start editing' }).click()
  const editor = message.locator('.ProseMirror')
  await expect(editor).toBeFocused()
  await editor.getByRole('link', { name: 'Museum' }).click()
  await expect(
    editor.getByText('](https://example.com/old)', { exact: true }),
  ).toBeVisible()
  await expect(editor.getByRole('link', { name: 'Museum' })).toHaveCount(0)

  const htmlLink = editor.getByRole('link', { name: 'HTML link' })
  expect(
    await htmlLink.evaluate((link) =>
      link.dispatchEvent(
        new MouseEvent('click', { bubbles: true, cancelable: true }),
      ),
    ),
  ).toBe(false)
})

test('dragging across the transcript gutters selects the same message lines', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1200, height: 850 })
  await page.goto('/?fixture=notes&id=notes&keyboardEdit')
  const paragraph = page
    .locator('[data-slot="text-block"] .chat-markdown p')
    .filter({ hasText: 'Message paragraph 34' })
  await paragraph.scrollIntoViewIfNeeded()

  const { inside, start, end, gap, text } = await paragraph.evaluate(
    (element) => {
      const range = document.createRange()
      range.selectNodeContents(element)
      const rects = [...range.getClientRects()]
      const first = rects[0]!
      const last = rects.at(-1)!
      const pane = element
        .closest('[data-slot="chat-layout"]')!
        .getBoundingClientRect()
      const { bottom } = element.getBoundingClientRect()
      const { top } = element.nextElementSibling!.getBoundingClientRect()
      return {
        gap: { x: pane.right - 20, y: (bottom + top) / 2 },
        inside: { x: first.left + 1, y: first.top + first.height / 2 },
        start: { x: pane.left + 20, y: first.top + first.height / 2 },
        end: { x: pane.right - 20, y: last.top + last.height / 2 },
        text: element.textContent!.trim(),
      }
    },
  )

  for (const [anchor, ...stops] of [
    [inside, end, gap, end],
    [start, end],
    [end, start],
  ]) {
    await page.mouse.click(end.x, end.y)
    await expect.poll(() => page.evaluate(() => getSelection()?.toString()))
      .toBe('')
    await page.mouse.move(anchor.x, anchor.y)
    await page.mouse.down()
    for (const focus of stops) {
      await page.mouse.move(focus.x, focus.y, { steps: 12 })
      expect(await page.evaluate(() => getSelection()?.toString().trim())).toBe(
        text,
      )
    }
    await page.mouse.up()
    await expect
      .poll(() =>
        page.evaluate(() => document.getSelection()?.toString().trim()),
      )
      .toBe(text)
  }

  await page.mouse.click(end.x, end.y, { button: 'right' })
  await expect(page.getByRole('menu')).toHaveCount(0)

  await page.evaluate(() => {
    const blank = document.createElement('div')
    blank.dataset.testid = 'blank-app-space'
    blank.style.cssText =
      'position:fixed;top:0;right:0;width:36px;height:36px;z-index:100'
    document.body.append(blank)
  })
  await page.getByTestId('blank-app-space').click()
  await expect.poll(() => page.evaluate(() => getSelection()?.toString())).toBe(
    '',
  )
})

test('dragging over the message footer keeps the last line selected', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1200, height: 850 })
  await page.goto('/?fixture=notes&id=notes&backgrounds&selectionFooter')
  const markdown = page.locator('[data-slot="text-block"] .chat-markdown')
  const footer = page.getByText('Worked for 28.7s', { exact: true })
  await expect(footer).toBeInViewport()

  const text = await markdown.innerText()
  const firstLine = await linePoint(markdown.locator('p').first())
  const lastLine = await linePoint(markdown.locator('p').last(), 'last')
  const duration = (await footer.boundingBox())!
  const pane = (await page.locator('[data-slot="chat-layout"]').boundingBox())!
  const surface = (await page
    .locator('[data-slot="message-background"]')
    .boundingBox())!
  const footerY = duration.y + duration.height / 2
  const selection = () =>
    page.evaluate(() => getSelection()?.toString().trim().replace(/\s+/g, ' '))
  const normalizedText = text.replace(/\s+/g, ' ')

  const rightGutter = pane.x + pane.width - 20
  await page.mouse.move(firstLine.start, firstLine.y)
  await page.mouse.down()
  await page.mouse.move(rightGutter, firstLine.y, { steps: 12 })
  await expect.poll(selection).toBe('Start of the message.')
  for (const [x, y] of [
    [rightGutter, lastLine.below],
    [pane.x + 20, lastLine.below],
    [pane.x + 20, footerY],
    [surface.x + 2, footerY],
    [duration.x + duration.width / 2, footerY],
    [rightGutter, footerY],
    [pane.x + 20, surface.y + surface.height - 2],
  ]) {
    await page.mouse.move(x, y, { steps: 12 })
    await expect.poll(selection).toBe(normalizedText)
  }
  await page.mouse.move(rightGutter, firstLine.y, { steps: 12 })
  await expect.poll(selection).toBe('Start of the message.')
  await page.mouse.move(rightGutter, footerY, { steps: 12 })
  await page.mouse.up()
  await expect.poll(selection).toBe(normalizedText)

  await footer.click()
  await expect.poll(selection).toBe('')
})

async function linePoint(line: Locator, edge: 'first' | 'last' = 'first') {
  return line.evaluate((element, edge) => {
    const range = document.createRange()
    range.selectNodeContents(element)
    const rects = [...range.getClientRects()]
    const rect = edge === 'first' ? rects[0]! : rects.at(-1)!
    const { x, y, height, right, bottom } = rect
    const below = (bottom + element.getBoundingClientRect().bottom) / 2
    return { start: x + 1, end: right - 1, y: y + height / 2, below }
  }, edge)
}

test('a drag starting below the last line anchors to the end of that message', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1200, height: 850 })
  await page.goto(
    '/?fixture=notes&id=notes&backgrounds&selectionFooter&footerStart',
  )
  const footer = page.getByText('Worked for 28.7s', { exact: true })
  const body = page.locator('[data-message-id="keyboard-edit"] .chat-markdown')
  const before = page.getByText('Content for before-footer', { exact: true })
  const after = page.getByText('Content for after-footer', { exact: true })
  await expect(footer).toBeInViewport()
  await expect(before).toBeInViewport()
  await expect(after).toBeInViewport()

  const firstLine = await linePoint(body.locator('p').first())
  const finalLine = await linePoint(body.locator('p').last(), 'last')
  const text = (await body.innerText()).replace(/\s+/g, ' ')
  const duration = (await footer.boundingBox())!
  const pane = (await page.locator('[data-slot="chat-layout"]').boundingBox())!
  const footerY = duration.y + duration.height / 2
  const leftGutter = pane.x + 20
  const rightGutter = pane.x + pane.width - 20
  const selection = () =>
    page.evaluate(() => getSelection()?.toString().trim().replace(/\s+/g, ' '))

  for (const [x, y] of [
    [rightGutter, footerY],
    [duration.x + duration.width / 2, footerY],
    [leftGutter, footerY],
    [leftGutter, finalLine.below],
    [rightGutter, finalLine.below],
  ]) {
    await footer.click()
    await expect.poll(selection).toBe('')
    await page.mouse.move(x, y)
    await page.mouse.down()
    await page.mouse.move(firstLine.start, firstLine.y, { steps: 12 })
    await expect.poll(selection).toBe(text)
    await page.mouse.move(x - 10, y, { steps: 4 })
    await expect.poll(selection).toBe('')
    await page.mouse.move(leftGutter, finalLine.y, { steps: 12 })
    await expect.poll(selection).toBe('Final line of the message.')
    await page.mouse.move(x, y, { steps: 12 })
    await expect.poll(selection).toBe('')
    await page.mouse.up()
  }

  const beforeLine = await linePoint(before)
  const afterLine = await linePoint(after)
  await page.mouse.move(rightGutter, footerY)
  await page.mouse.down()
  await page.mouse.move(beforeLine.start, beforeLine.y, { steps: 12 })
  await expect.poll(selection).toMatch(/^Content for before-footer.*Final line/)
  await page.mouse.move(afterLine.end, afterLine.y, { steps: 12 })
  await expect.poll(selection).toBe('Content for after-footer')
  await page.mouse.up()
  await expect.poll(selection).toBe('Content for after-footer')
})

test('work summaries and message headers use the text boundary of their own message', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1200, height: 850 })
  await page.goto(
    '/?fixture=notes&id=notes&backgrounds&selectionFooter&footerStart&workSummary',
  )
  const rows = page.locator('[data-message-id="keyboard-edit"][data-row-kind]')
  const body = rows.locator('[data-slot="text-block"] .chat-markdown')
  const work = rows.getByRole('button', { name: /Expand work/ })
  const header = rows.locator('[data-slot="message-header"]')
  const before = page.getByText('Content for before-footer', { exact: true })
  await expect(before).toBeInViewport()
  await expect(work).toBeInViewport()
  await expect(page.locator('.chat-transcript-column').locator('..')).toHaveCSS(
    'opacity',
    '1',
  )

  const pane = (await page.locator('[data-slot="chat-layout"]').boundingBox())!
  const left = pane.x + 20
  const right = pane.x + pane.width - 20
  const previous = await linePoint(before)
  const first = await linePoint(body.locator('p').first())
  const last = await linePoint(body.locator('p').last(), 'last')
  const bounds = (await work.boundingBox())!
  const workY = bounds.y + bounds.height / 2
  const headerBounds = (await header.boundingBox())!
  const headerY = headerBounds.y + headerBounds.height / 2
  const selected = () =>
    page.evaluate(() => getSelection()?.toString().trim().replace(/\s+/g, ' '))
  const text = (await body.innerText()).replace(/\s+/g, ' ')

  await page.mouse.move(last.end, last.y)
  await page.mouse.down()
  const componentStops = [[left, workY], [bounds.x + 5, workY], [right, headerY]]
  for (const [x, y] of componentStops) {
    await page.mouse.move(x, y, { steps: 12 })
    await expect.poll(selected).toBe(text)
  }
  await page.mouse.move(left, last.y, { steps: 12 })
  await expect.poll(selected).toBe('Final line of the message.')
  await page.mouse.move(right, workY, { steps: 12 })
  await page.mouse.up()
  await expect.poll(selected).toBe(text)

  for (const [x, y] of componentStops) {
    await page.mouse.click(right, first.y)
    await page.mouse.move(x, y)
    await page.mouse.down()
    await page.mouse.move(x - 10, y, { steps: 4 })
    await expect.poll(selected).toBe('')
    await page.mouse.move(right, first.y, { steps: 12 })
    await expect.poll(selected).toBe('Start of the message.')
    await page.mouse.move(x, y, { steps: 12 })
    await expect.poll(selected).toBe('')
    await page.mouse.up()
  }

  await page.mouse.move(left, workY)
  await page.mouse.down()
  await page.mouse.move(previous.start, previous.y, { steps: 12 })
  await page.mouse.up()
  await expect.poll(selected).toBe('Content for before-footer')

  await expect(work).toHaveAttribute('aria-expanded', 'false')
  await work.click()
  await expect(rows.getByRole('button', { name: /Collapse work/ })).toBeVisible()
})

test('heading dividers and horizontal rules stay within the message while selecting', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1200, height: 850 })
  await page.goto('/?fixture=notes&id=notes&keyboardEdit&selectionDividers')
  const markdown = page.locator('[data-slot="text-block"] .chat-markdown')
  const heading = markdown.getByRole('heading', { name: 'Wide heading' })
  await heading.scrollIntoViewIfNeeded()

  const measure = () => markdown.evaluate(element => {
    const rule = element.querySelector('hr')!.getBoundingClientRect()
    const headings = [...element.querySelectorAll('.markdown-heading-divider')]
    return headings.map(heading => {
      const { left, right, width } = heading.getBoundingClientRect()
      const divider = getComputedStyle(heading, '::after')
      return {
        left: left + (parseFloat(divider.left) || 0) - rule.left,
        right: right - (parseFloat(divider.right) || 0) - rule.right,
        width,
        ruleWidth: rule.width,
      }
    })
  })
  const before = await measure()
  const text = await heading.getByText('Wide heading').boundingBox()
  await page.mouse.move(text!.x + text!.width / 2, text!.y + text!.height / 2)
  await page.mouse.down()
  await page.mouse.move(1180, text!.y + text!.height / 2, { steps: 10 })
  const during = await measure()
  await page.mouse.up()

  expect(before).toHaveLength(2)
  expect(during[0]!.width).toBeGreaterThan(before[0]!.width)
  for (const [i, divider] of during.entries()) {
    expect(divider.left).toBeCloseTo(0, 0)
    expect(divider.right).toBeCloseTo(0, 0)
    expect(divider.ruleWidth).toBeCloseTo(before[i]!.ruleWidth, 0)
  }
  expect(await measure()).toEqual(before)

  const rule = (await markdown.locator('hr').boundingBox())!
  const paragraph = markdown.getByText('The next paragraph.')
  const end = await linePoint(paragraph)
  await page.mouse.click(end.end + 2, end.y)
  await page.mouse.down()
  await page.mouse.move(1180, rule.y + rule.height / 2, { steps: 10 })
  await page.mouse.up()
  await expect.poll(() =>
    page.evaluate(() => getSelection()?.toString().trim())
  ).toBe('The next paragraph.')
})
