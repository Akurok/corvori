import { expect, type Locator, type Page, test } from '@playwright/test'

const bounds = '[data-slot="message-background"]'
const tint = '[data-slot="message-background-tint"]'
const surface = (id: string) => `${bounds}[data-palette-message-id="${id}"]`
const row = (id: string, kind: string) =>
  `[data-slot="virtualized-item"][data-message-id="${id}"][data-row-kind="${kind}"]`

async function holdMessageDeletion(page: Page, query = '') {
  const response = Promise.withResolvers<number>()
  await page.route('**/fixture-message-deletion', async (route) => {
    await route.fulfill({ status: await response.promise })
  })
  await page.goto(
    `/?fixture=notes&id=notes&backgrounds&deleteSteps&holdMessageDeletion${query}`,
  )
  return response.resolve
}

async function openTranscript(page: Page, query = '') {
  await page.goto(`/?fixture=notes&id=notes&backgrounds${query}`)
  await expect(page.locator(surface('work')).first()).toBeVisible()
  const viewport = page.viewportSize()!
  await page.mouse.move(viewport.width / 2, viewport.height / 2)
  await page.mouse.wheel(0, -1200)
  await expect(page.locator(row('work', 'header'))).toBeInViewport()
}

async function expectCentered(page: Page, message: Locator) {
  const layout = (await page
    .locator('[data-slot="chat-layout"]')
    .boundingBox())!
  const { x, width } = (await message.boundingBox())!
  expect(x - layout.x).toBeCloseTo(layout.x + layout.width - x - width, 0)
}

test('covers the work details and streamed text, with the footer below', async ({ page }) => {
  await page.setViewportSize({ width: 1200, height: 820 })
  await openTranscript(page)
  await page.addStyleTag({
    content: '[data-slot="chat-layout"] { margin-inline: 140px 24px; }',
  })
  const background = page.locator(surface('work'))
  const work = page.locator('[data-slot="work-block"]')
  const footer = page.locator(row('work', 'footer'))
  await expect(footer).toContainText('Worked for')
  const workActions = footer.locator('[data-slot="message-footer-actions"]')
  await expect(workActions.getByRole('button', { name: 'Copy message' })).toBeVisible()
  await expect(workActions.getByRole('button', { name: 'Retry message' })).toBeVisible()
  await expect(workActions.getByRole('button', { name: 'Branch session' })).toBeVisible()
  const actionsBox = (await workActions.boundingBox())!
  const workedForBox = (await footer.getByText(/Worked for/).boundingBox())!
  expect(actionsBox.x).toBeGreaterThanOrEqual(workedForBox.x + workedForBox.width)
  const userActions = page
    .locator(row('next', 'footer'))
    .locator('[data-slot="message-footer-actions"]')
  await expect(userActions.getByRole('button', { name: 'Copy message' })).toBeVisible()
  await expect(userActions.getByRole('button', { name: 'Retry message' })).toHaveCount(0)
  await expect(userActions.getByRole('button', { name: 'Branch session' })).toBeVisible()
  const userActionsBox = (await userActions.boundingBox())!
  expect(actionsBox.x + actionsBox.width).toBeCloseTo(
    userActionsBox.x + userActionsBox.width,
    0,
  )
  await expect(background).toHaveCount(1)
  await expectCentered(page, background)
  await expectCentered(page, page.locator(surface('next')))
  const before = (await background.boundingBox())!
  const header = (await page.locator(row('work', 'header')).boundingBox())!
  const avatar = (await page
    .locator(row('work', 'header'))
    .locator('[data-slot="avatar"]')
    .boundingBox())!
  const headerName = (await page
    .locator(row('work', 'header'))
    .locator('[data-slot="message-header"] span[title]')
    .boundingBox())!
  const firstBody = (await page
    .locator(row('work', 'work'))
    .locator('[data-slot="message-row"]')
    .boundingBox())!
  const footerContent = (await footer
    .locator('[data-slot="message-row"]')
    .boundingBox())!
  expect(firstBody.y - before.y).toBeCloseTo(16, 0)
  expect(header.x - before.x).toBeCloseTo(20, 0)
  expect(headerName.x).toBeCloseTo(before.x, 0)
  expect(avatar.x + avatar.width).toBeLessThan(before.x)
  expect(before.y).toBeGreaterThanOrEqual(header.y + header.height)
  // The footer sits outside the surface, like the header above it.
  expect(footerContent.y).toBeGreaterThanOrEqual(before.y + before.height)
  const next = (await page.locator(surface('next')).boundingBox())!
  expect(next.y - before.y - before.height).toBeGreaterThan(20)

  const opening = await sampleWorkPadding(work, surface('work'))
  expect(opening.sawTransition).toBe(true)
  expect(Math.min(...opening.samples)).toBeGreaterThanOrEqual(
    opening.samples[0]! - 1,
  )
  await expect
    .poll(async () => (await background.boundingBox())?.height)
    .toBeGreaterThan(before.height + 60)
  const expanded = (await background.boundingBox())!

  const closing = await sampleWorkPadding(work, surface('work'))
  expect(closing.sawTransition).toBe(true)
  expect(Math.min(...closing.samples)).toBeGreaterThanOrEqual(
    opening.samples[0]! - 1,
  )
  await work.click()
  await expect
    .poll(async () => (await background.boundingBox())?.height)
    .toBeGreaterThan(before.height + 60)
  await page.evaluate(() => window.dispatchEvent(new Event('stream-fixture-text')))
  await expect
    .poll(async () => (await background.boundingBox())?.height)
    .toBeGreaterThan(expanded.height + 300)

  await page.mouse.wheel(0, 900)
  await expect(page.locator(row('work', 'header'))).toHaveCount(0)
  await expect(background).toBeInViewport()
  expect((await background.boundingBox())!.y).toBeLessThan(-500)
})

async function sampleWorkPadding(trigger: Locator, surfaceSelector: string) {
  return trigger.evaluate(async (element, selector) => {
    const surface = document.querySelector(selector)!
    const transcript = element.closest('[data-slot="transcript-window"]')!
    const detail = () =>
      transcript.querySelector(
        '[data-work-id] [data-slot="virtualized-row-transition"]',
      )
    const active = () =>
      transcript.querySelector(
        '[data-work-id] [data-slot="virtualized-row-transition"][data-state]',
      )
    const gap = () => {
      const bottom = (detail() ?? element).getBoundingClientRect().bottom
      return surface.getBoundingClientRect().bottom - bottom
    }
    const samples = [gap()]
    let sawTransition = false
    ;(element as HTMLButtonElement).click()
    for (let frames = 0; frames < 120; frames++) {
      await new Promise<void>((resolve) => {
        requestAnimationFrame(() => setTimeout(resolve, 0))
      })
      samples.push(gap())
      if (active()) sawTransition = true
      else if (sawTransition) break
    }
    return { samples, sawTransition }
  }, surfaceSelector)
}

test('uses the sender palette in both modes and keeps highlights above the tint', async ({ page }) => {
  await page.setViewportSize({ width: 460, height: 820 })
  await page.emulateMedia({ colorScheme: 'light' })
  await openTranscript(page)
  const background = page.locator(surface('work'))
  const color = background.locator(tint)
  await expect(color).toHaveCSS('--source-color', '#176b46')
  await expect(color).toHaveCSS('color-scheme', 'light')
  const light = await color.evaluate(
    (el) => getComputedStyle(el).backgroundColor,
  )
  await page.emulateMedia({ colorScheme: 'dark' })
  await expect(color).toHaveCSS('color-scheme', 'dark')
  await expect(color).not.toHaveCSS('background-color', light)
  const { x, width } = (await background.boundingBox())!
  expect(x).toBeGreaterThanOrEqual(0)
  expect(x + width).toBeLessThanOrEqual(461)
  await expectCentered(page, background)

  const avatar = page
    .locator(row('work', 'header'))
    .locator('[data-slot="avatar"]')
  await avatar.click({ button: 'right' })
  const highlight = page.locator('[data-slot="message-highlight"]')
  await expect(highlight).toBeVisible()
  await expect(highlight).toHaveCSS(
    'border-radius',
    await background.evaluate(
      (element) => getComputedStyle(element).borderRadius,
    ),
  )
  expect(
    await highlight.evaluate((el) =>
      el.previousElementSibling?.contains(
        document.querySelector('[data-slot="message-background"]'),
      )
    ),
  ).toBe(true)

  await page.keyboard.press('Escape')
  await expect(highlight).toHaveCount(0)
  await page
    .getByText('Regression checks passed.', { exact: true })
    .first()
    .click({ button: 'right' })
  await expect(highlight).toHaveCSS('border-radius', '0px')
})

test('right-clicking the only answer highlights the whole message with thinking', async ({ page }) => {
  await openTranscript(page, '&thinkingWork=single')
  const background = page.locator(surface('work'))
  await page
    .getByText('Finished thinking.', { exact: true })
    .click({ button: 'right' })

  await expect(
    page.getByRole('menuitem', { name: 'Delete Message', exact: true }),
  ).toBeVisible()
  const highlight = page.locator('[data-slot="message-highlight"]')
  await expect
    .poll(() => highlight.boundingBox())
    .toEqual(await background.boundingBox())
})

test('a selected agent step follows its own corners inside a rounded background', async ({ page }) => {
  await page.setViewportSize({ width: 1200, height: 1000 })
  await page.goto('/?fixture=notes&id=notes&shellReports&backgrounds')
  const firstMessage = page
    .locator('[data-slot="message-background-part"]')
    .first()
  await expect(firstMessage).toHaveAttribute('data-flat-end')
  const step = page.getByText('Agent progress', { exact: true })
  const stepSurface = page
    .locator('[data-slot="message-highlight-target"]')
    .filter({ has: step })
  const stepRadius = await stepSurface.evaluate(
    (element) => getComputedStyle(element).borderRadius,
  )
  await step.click({ button: 'right' })
  const highlight = page.locator('[data-slot="message-highlight"]')
  await expect(highlight).toHaveCSS('border-radius', stepRadius)
  const selection = (await highlight.boundingBox())!
  const message = (await firstMessage.boundingBox())!
  expect(selection.x).toBeCloseTo(message.x, 0)
  expect(selection.width).toBeCloseTo(message.width, 0)
  expect(selection.height).toBeLessThan(message.height)
})

test('moves the avatar into the gutter only when the padded background fits', async ({ page }) => {
  await page.setViewportSize({ width: 840, height: 1000 })
  await openTranscript(page)
  const header = page.locator(row('work', 'header'))
  const avatar = header.locator('[data-slot="avatar"]')
  const background = page.locator(surface('work'))
  const avatarOffset = async () =>
    (await avatar.boundingBox())!.x - (await background.boundingBox())!.x

  await expect.poll(avatarOffset).toBeCloseTo(0, 0)
  await expectCentered(page, background)
  await page.setViewportSize({ width: 860, height: 1000 })
  await expect
    .poll(async () => {
      const icon = (await avatar.boundingBox())!
      return (await background.boundingBox())!.x - icon.x - icon.width
    })
    .toBeGreaterThan(0)
  const headerName = header.locator('[data-slot="message-header"] span[title]')
  await expect
    .poll(async () => {
      const label = (await headerName.boundingBox())!
      return (await background.boundingBox())!.y - label.y - label.height
    })
    .toBeCloseTo(8, 0)
  expect((await background.boundingBox())!.x).toBeGreaterThanOrEqual(8)
  await expectCentered(page, background)
})

async function sampleGutterChange(layout: Locator, width: number) {
  return layout.evaluate(
    (element, { width, backgroundSelector, headerSelector }) => {
      const background = element.querySelector(backgroundSelector)!
      const header = element.querySelector(headerSelector)!
      const avatar = header.querySelector('[data-slot="avatar"]')!
      const sample = () => {
        const bg = background.getBoundingClientRect()
        const icon = avatar.getBoundingClientRect()
        const pane = element.getBoundingClientRect()
        return {
          width: bg.width,
          avatarOffset: icon.x - header.getBoundingClientRect().x,
          centerOffset: bg.x + bg.width / 2 - (pane.x + pane.width / 2),
        }
      }

      const frames = [sample()]
      element.style.width = `${width}px`
      frames.push(sample())
      const transcript = background.closest('[data-slot="transcript-window"]')!
      const animations = transcript
        .parentElement!.getAnimations({ subtree: true })
        .map((animation) => ({
          animation,
          endTime: Number(animation.effect?.getComputedTiming().endTime),
        }))
        .filter(({ endTime }) => Number.isFinite(endTime))

      for (const progress of [0.25, 0.5, 0.75]) {
        for (const { animation, endTime } of animations) {
          animation.currentTime = progress * endTime
        }
        frames.push(sample())
      }
      for (const { animation } of animations) animation.finish()
      return [...frames, sample()]
    },
    {
      width,
      backgroundSelector: surface('work'),
      headerSelector: row('work', 'header'),
    },
  )
}

test('keeps the surface centered and fixed in width as the avatar moves', async ({ page }) => {
  await page.setViewportSize({ width: 1000, height: 1000 })
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await openTranscript(page)
  const layout = page.locator('[data-slot="chat-layout"]')
  const avatar = page
    .locator(row('work', 'header'))
    .locator('[data-slot="avatar"]')
  await page.addStyleTag({
    content: '[data-slot="chat-layout"] { width: 790px; margin-inline: auto; }',
  })
  await expect(avatar).toHaveCSS('margin-left', '0px')

  for (const width of [860, 790]) {
    const frames = await sampleGutterChange(layout, width)
    const [first, resized, ...transition] = frames
    const last = frames.at(-1)!
    const minOffset = Math.min(first!.avatarOffset, last.avatarOffset)
    const maxOffset = Math.max(first!.avatarOffset, last.avatarOffset)
    expect(maxOffset - minOffset).toBeGreaterThan(40)
    expect(
      transition.some(
        (frame) =>
          frame.avatarOffset > minOffset + 2
          && frame.avatarOffset < maxOffset - 2,
      ),
    ).toBe(true)
    expect(
      Math.max(
        ...transition.map((frame) => Math.abs(frame.width - resized!.width)),
      ),
    ).toBeLessThan(0.5)
    expect(
      Math.max(...frames.map((frame) => Math.abs(frame.centerOffset))),
    ).toBeLessThan(0.5)
  }

  await page.emulateMedia({ reducedMotion: 'reduce' })
  const reduced = await sampleGutterChange(layout, 860)
  const [before, after] = reduced
  expect(before!.avatarOffset - after!.avatarOffset).toBeGreaterThan(40)
  expect(after!.avatarOffset).toBeCloseTo(reduced.at(-1)!.avatarOffset, 0)
})

test('persists the Appearance switch and removes the background layer', async ({ page }) => {
  await openTranscript(page)
  const roundedRadius = await page
    .locator(surface('work'))
    .evaluate((element) => getComputedStyle(element).borderRadius)
  await page.getByText('Appearance', { exact: true }).click()
  const toggle = page.getByRole('switch', { name: 'Message backgrounds' })
  await expect(toggle).toBeChecked()
  await toggle.click()
  await page.getByRole('button', { name: 'Save appearance' }).click()
  await expect(page.locator(bounds)).toHaveCount(0)

  await page.reload()
  await expect(page.locator(row('work', 'group')).first()).toBeVisible()
  await expect(page.locator(bounds)).toHaveCount(0)
  const text = page.locator(row('work', 'group')).first()
  await expectCentered(page, text.locator('[data-slot="message-row"]'))

  await page
    .getByText('Regression checks passed.', { exact: true })
    .first()
    .click({ button: 'right' })
  const highlight = page.locator('[data-slot="message-highlight"]')
  await expect(highlight).toHaveCSS('border-radius', roundedRadius)
  await page.keyboard.press('Escape')

  await page.getByText('Appearance', { exact: true }).click()
  await expect(toggle).not.toBeChecked()
})

test('contains collapsed and expanded notes in the sender background', async ({ page }) => {
  await page.setViewportSize({ width: 1200, height: 1000 })
  await openTranscript(page, '&backgroundNotes')
  const surfaces = page.locator(surface('work'))
  const notes = page.locator('[data-slot="note-group-block"]')
  const noteRows = page.locator(
    '[data-row-kind="note-group"], [data-row-kind="hidden"]',
  )
  const lastNote = page.locator(row('skills', 'hidden'))
  await expect(surfaces).toHaveCount(1)
  const header = page.locator(row('work', 'header'))
  expect((await notes.boundingBox())!.x).toBeCloseTo(
    (await header.boundingBox())!.x,
    0,
  )

  async function expectNotesInsideGroup() {
    const first = (await noteRows.first().boundingBox())!
    const last = (await noteRows.last().boundingBox())!
    const background = (await surfaces.boundingBox())!
    expect(background.y).toBeLessThan(first.y)
    expect(background.y + background.height).toBeGreaterThan(
      last.y + last.height,
    )
  }

  async function leadingGap() {
    const first = (await noteRows.first().boundingBox())!
    const label = (await notes.boundingBox())!
    return label.y - first.y
  }

  async function trailingGap(next: Locator) {
    const last = (await lastNote.boundingBox())!
    const following = (await next.boundingBox())!
    return following.y - last.y - last.height
  }

  await expectNotesInsideGroup()
  await notes.click()
  await expect(lastNote.locator('[data-slot="hidden-chip"]')).toBeVisible()
  await expect(
    lastNote.locator('[data-slot="virtualized-row-transition"]'),
  ).not.toHaveAttribute('data-state')
  await expectNotesInsideGroup()

  const continuation = page
    .locator(row('continued', 'group'))
    .locator('[data-slot="message-row"]')
  const before = await leadingGap()
  const after = await trailingGap(continuation)
  await page.getByText('Appearance', { exact: true }).click()
  await page.getByRole('switch', { name: 'Message backgrounds' }).click()
  await page.getByRole('button', { name: 'Save appearance' }).click()
  await expect(surfaces).toHaveCount(0)
  await expect.poll(leadingGap).toBeGreaterThan(before)
  await expect.poll(() => trailingGap(continuation)).toBeGreaterThan(after)
})

test('lays out and highlights summaries at their full width', async ({ page }) => {
  await page.setViewportSize({ width: 1200, height: 820 })
  await page.goto('/?fixture=notes&id=notes&backgrounds&compaction')
  const summary = page.locator('[data-slot="summary-block"]').first()
  await expect(summary).toBeInViewport()
  await expect(
    page.locator(
      `${bounds}:not([data-palette-message-id]), ${surface('summary')}`,
    ),
  ).toHaveCount(0)
  await expect(page.locator(row('summary', 'header'))).toHaveCount(0)
  await expect(page.locator(row('summary', 'footer'))).toHaveCount(0)

  await page.addStyleTag({
    content: '[data-slot="chat-layout"] { --source-color: #274cad; }',
  })
  const background = page.locator(bounds).last()
  await expect(background.locator(tint)).toHaveCSS('--source-color', '#176b46')
  await expect(summary).toHaveCSS('--source-color', '#274cad')

  const card = (await background.boundingBox())!
  const summaryBox = (await summary.boundingBox())!
  expect(summaryBox.x).toBeCloseTo(card.x, 0)
  expect(summaryBox.width).toBeCloseTo(card.width, 0)

  await summary
    .getByRole('button', { name: 'Summary', exact: true })
    .click({ button: 'right' })
  const highlight = page.locator('[data-slot="message-highlight"]')
  const divider = page.getByText('Compacted', { exact: true }).locator('..')
  await expect(highlight).toBeVisible()
  const dividerBox = (await divider.boundingBox())!
  const highlightBox = (await highlight.boundingBox())!
  expect(highlightBox.x).toBeLessThanOrEqual(summaryBox.x)
  expect(highlightBox.x + highlightBox.width).toBeGreaterThanOrEqual(
    summaryBox.x + summaryBox.width,
  )
  expect(highlightBox.y + highlightBox.height).toBeGreaterThanOrEqual(
    dividerBox.y + dividerBox.height,
  )
})

test('deleting the only thought explains that the message will also be removed', async ({ page }) => {
  await page.goto(
    '/?fixture=notes&id=notes&backgrounds&composer&deleteSteps&avatarReasoning&thoughtOnly',
  )
  const thought = page.getByRole('button', { name: 'Toggle latest thinking' })
  await thought.click({ button: 'right' })
  const highlight = page.locator('[data-slot="message-highlight"]')
  await expect(highlight).toBeVisible()
  await page
    .getByRole('menuitem', { name: 'Delete Block', exact: true })
    .click()
  const dialog = page.getByRole('alertdialog', { name: 'Delete this block?' })
  await expect(dialog).toContainText(
    'Deleting it will also delete the message.',
  )
  await dialog.getByRole('button', { name: 'Delete', exact: true }).click()
  await expect(dialog).toHaveCount(0)
  await page.reload()
  await expect(page.getByText('Keep prefix', { exact: true })).toBeVisible()
  await expect(thought).toHaveCount(0)
  await expect(
    page.getByText('Content for next-sender', { exact: true }),
  ).toBeVisible()
})

test('header thinking block deletes only the thought while message deletion highlights both body and header thought', async ({ page }) => {
  await page.setViewportSize({ width: 1200, height: 1000 })
  await page.goto(
    '/?fixture=notes&id=notes&backgrounds&deleteSteps&avatarReasoning',
  )
  const header = page.locator(row('work', 'header'))
  const name = header.locator('[data-slot="message-header"] span[title]')
  const thought = header.getByRole('button', {
    name: 'Toggle latest thinking',
  })
  const owner = page.getByText('Content for sibling', { exact: true })
  const prefix = page.getByText('Keep prefix', { exact: true })
  const selection = page.locator('[data-slot="message-highlight"]')
  async function highlightWidthAt(text: Locator) {
    const box = (await text.boundingBox())!
    return selection.evaluateAll(
      (nodes, y) =>
        nodes
          .map((node) => node.getBoundingClientRect())
          .find((rect) => rect.top <= y && y <= rect.bottom)?.width ?? 0,
      box.y + box.height / 2,
    )
  }

  await name.click({ button: 'right' })
  await expect(page.getByRole('menu')).toHaveCount(0)

  await thought.click({ button: 'right' })
  await expect(page.getByRole('menu').getByRole('menuitem')).toHaveText([
    'Copy Block',
    'Delete Block',
  ])
  await expect(selection).toHaveCount(1)
  const nameBox = (await name.boundingBox())!
  const collapsedHighlight = (await selection.boundingBox())!
  expect(collapsedHighlight.x).toBeGreaterThanOrEqual(
    nameBox.x + nameBox.width - 1,
  )
  await page.keyboard.press('Escape')

  // Hovering Retry Message or Delete Message on the owning message highlights both its slice and its detached header thought.
  await owner.click({ button: 'right' })
  await page
    .getByRole('menuitem', { name: 'Retry Message', exact: true })
    .hover()
  await expect(selection).toHaveCount(2)
  await expect.poll(() => highlightWidthAt(thought)).toBeGreaterThan(0)
  await expect.poll(() => highlightWidthAt(owner)).toBeGreaterThan(0)
  expect(await highlightWidthAt(prefix)).toBe(0)

  await page
    .getByRole('menuitem', { name: 'Delete Message', exact: true })
    .hover()
  await expect(selection).toHaveCount(2)
  await expect.poll(() => highlightWidthAt(thought)).toBeGreaterThan(0)
  await expect.poll(() => highlightWidthAt(owner)).toBeGreaterThan(0)
  expect(await highlightWidthAt(prefix)).toBe(0)
  await page.keyboard.press('Escape')

  await thought.click()
  const content = header.locator('[data-slot="reasoning-content"]')
  const reasoningSurface = header.locator('[data-slot="reasoning-surface"]')
  await expect(content).toBeVisible()
  await content.click({ button: 'right' })
  await expect(page.getByRole('menu').getByRole('menuitem')).toHaveText([
    'Copy Block',
    'Delete Block',
  ])
  await expect(selection).toHaveCount(1)
  const surfaceBox = (await reasoningSurface.boundingBox())!
  const expandedHighlight = (await selection.boundingBox())!
  expect(expandedHighlight.x).toBeLessThan(surfaceBox.x)
  expect(expandedHighlight.y).toBeLessThan(surfaceBox.y)
  expect(expandedHighlight.x + expandedHighlight.width).toBeGreaterThan(
    surfaceBox.x + surfaceBox.width,
  )
  expect(expandedHighlight.y + expandedHighlight.height).toBeGreaterThan(
    surfaceBox.y + surfaceBox.height,
  )
  await page
    .getByRole('menuitem', { name: 'Delete Block', exact: true })
    .click()
  const dialog = page.getByRole('alertdialog', { name: 'Delete this block?' })
  await dialog.getByRole('button', { name: 'Delete', exact: true }).click()
  await expect(dialog).toHaveCount(0)
  await page.reload()
  await expect(prefix).toBeVisible()
  await expect(thought).toHaveCount(0)
  await expect(owner).toBeVisible()
  await expect(
    page.getByText('Content for next-sender', { exact: true }),
  ).toBeVisible()
})

test('reasoning header collapses its chevron at rest and animates expand and collapse smoothly', async ({ page }) => {
  await page.setViewportSize({ width: 1200, height: 1000 })
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await page.goto(
    '/?fixture=notes&id=notes&backgrounds&deleteSteps&avatarReasoning',
  )
  const header = page.locator(row('work', 'header'))
  const reasoningSurface = header.locator('[data-slot="reasoning-surface"]')
  const thought = header.getByRole('button', { name: 'Toggle latest thinking' })
  const chevron = thought.locator('.chat-reasoning-header-chevron')
  const timestamp = header.locator('[data-slot="message-timestamp"]')
  const card = page.locator(surface('work'))

  await expect(thought).toBeVisible()
  await expect(chevron).toHaveCSS('width', '0px')

  const cardBox = (await card.boundingBox())!
  const closedSurface = (await reasoningSurface.boundingBox())!
  expect(closedSurface.width).toBeCloseTo(cardBox.width, 0)

  const labelText = thought.locator('span').first()
  const restingLabel = (await labelText.boundingBox())!
  const restingTime = (await timestamp.boundingBox())!
  expect(restingTime.x - (restingLabel.x + restingLabel.width)).toBeCloseTo(8, 0)

  await thought.hover()
  await expect(chevron).toHaveCSS('width', '14px')
  const hoveredTime = (await timestamp.boundingBox())!
  expect(hoveredTime.x - restingTime.x).toBeCloseTo(16, 0)

  async function sampleSurfaceFrames() {
    return reasoningSurface.evaluate(
      (element) =>
        new Promise<Array<{ height: number; width: number }>>((resolve) => {
          const frames: Array<{ height: number; width: number }> = []
          const start = performance.now()
          const step = () => {
            const rect = element.getBoundingClientRect()
            frames.push({ height: rect.height, width: rect.width })
            if (performance.now() - start >= 320) resolve(frames)
            else requestAnimationFrame(step)
          }
          requestAnimationFrame(step)
        }),
    )
  }

  const expandFramesPromise = sampleSurfaceFrames()
  await thought.click()
  const expandFrames = await expandFramesPromise
  const openHeight = expandFrames.at(-1)!.height
  expect(openHeight).toBeGreaterThan(closedSurface.height + 20)
  expect(
    expandFrames.some(
      (frame) => frame.height > closedSurface.height + 4 && frame.height < openHeight - 4,
    ),
  ).toBe(true)
  expect(
    Math.max(
      ...expandFrames.map((frame) => Math.abs(frame.width - cardBox.width)),
    ),
  ).toBeLessThan(1)

  // Moving the pointer away keeps the chevron visible while expanded.
  await page.mouse.move(0, 0)
  await expect(chevron).toHaveCSS('width', '14px')

  const collapseFramesPromise = sampleSurfaceFrames()
  await thought.click()
  const collapseFrames = await collapseFramesPromise
  const finalHeight = collapseFrames.at(-1)!.height
  expect(finalHeight).toBeCloseTo(closedSurface.height, 0)
  expect(
    collapseFrames.some(
      (frame) => frame.height > finalHeight + 4 && frame.height < openHeight - 4,
    ),
  ).toBe(true)
  expect(
    Math.max(
      ...collapseFrames.map((frame) => Math.abs(frame.width - cardBox.width)),
    ),
  ).toBeLessThan(1)

  await page.mouse.move(0, 0)
  await expect(chevron).toHaveCSS('width', '0px')
})

test('shared avatar does not open a context menu and Copy Message previews only text blocks', async ({ page }) => {
  await page.setViewportSize({ width: 1200, height: 1000 })
  await page.goto(
    '/?fixture=notes&id=notes&backgrounds&deleteSteps&avatarReasoning',
  )
  const avatar = page
    .locator(row('work', 'header'))
    .locator('[data-slot="avatar"]')
  await avatar.click({ button: 'right' })
  await expect(page.getByRole('menu')).toHaveCount(0)

  const summary = page.getByRole('button', { name: /Expand work/ })
  await summary.click({ button: 'right' })
  const highlight = page.locator('[data-slot="message-highlight"]')
  await expect(highlight).toHaveCount(1)

  const copyMessage = page.getByRole('menuitem', {
    name: 'Copy Message',
    exact: true,
  })
  await copyMessage.hover()
  await expect(highlight).toHaveCount(2)
  for (const label of ['Keep prefix', 'Final step']) {
    const textBox = (await page.getByText(label, { exact: true }).boundingBox())!
    const covered = await highlight.evaluateAll(
      (nodes, y) =>
        nodes.some((node) => {
          const rect = node.getBoundingClientRect()
          return rect.top <= y && y <= rect.bottom
        }),
      textBox.y + textBox.height / 2,
    )
    expect(covered).toBe(true)
  }
})

for (const all of [false, true]) {
  test(`grouped tool selection removes ${all ? 'through the session tail' : 'only the selected calls'}`, async ({ page }) => {
    await page.setViewportSize({ width: 1200, height: 1000 })
    await page.goto('/?fixture=notes&id=notes&backgrounds&deleteSteps')
    await page.getByRole('button', { name: /Expand work/ }).click()
    const transition = page
      .locator('[data-work-id] [data-slot="virtualized-row-transition"]')
      .filter({ hasText: 'second.md' })
    await expect(transition).toBeVisible()
    await expect(transition).not.toHaveAttribute('data-state')
    await page
      .getByText('second.md', { exact: true })
      .click({ button: 'right' })
    const highlight = page.locator('[data-slot="message-highlight"]')
    await expect(highlight).toBeVisible()
    const box = (await highlight.boundingBox())!
    for (const name of ['first.md', 'second.md']) {
      const file = (await page.getByText(name, { exact: true }).boundingBox())!
      expect(file.y).toBeGreaterThanOrEqual(box.y)
      expect(file.y + file.height).toBeLessThanOrEqual(box.y + box.height)
    }
    await page.getByRole('menuitem', { name: 'Delete', exact: true }).hover()
    await expect(
      page.getByRole('menuitem', { name: 'Delete Message', exact: true }),
    ).toBeVisible()
    await page.getByRole('menuitem', { name: 'Delete Block' }).click()
    await page
      .getByRole('alertdialog')
      .getByRole('button', { name: all ? 'Delete all' : 'Delete', exact: true })
      .click()
    await expect(page.getByRole('alertdialog')).toHaveCount(0)
    await page.reload()
    await expect(page.getByText('Keep prefix', { exact: true })).toBeVisible()
    await expect(page.getByRole('button', { name: /Expand work/ })).toHaveCount(
      0,
    )
    for (const text of ['Final step', 'Content for sibling']) {
      if (all) {
        await expect(page.getByText(text, { exact: true })).toHaveCount(0)
      } else await expect(page.getByText(text, { exact: true })).toBeVisible()
    }
  })
}

test('the highlight animates between a work summary and a text block', async ({ page }) => {
  await page.setViewportSize({ width: 1200, height: 1000 })
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await page.goto('/?fixture=notes&id=notes&backgrounds&deleteSteps')
  const text = page.getByText('Final step', { exact: true })
  const summary = page.getByRole('button', {
    name: /Expand work: Read 2 files/,
  })
  const highlight = page.locator('[data-slot="message-highlight"]')
  await text.click({ button: 'right' })
  await expect(highlight).toHaveCSS('opacity', '1')
  for (const target of [summary, text]) {
    const trace = await highlight.evaluateHandle((overlay) => {
      const positions = [overlay.getBoundingClientRect().top]
      const done = new Promise<void>((resolve) => {
        document.addEventListener(
          'contextmenu',
          async () => {
            const deadline = performance.now() + 300
            while (performance.now() < deadline) {
              await new Promise(requestAnimationFrame)
              positions.push(overlay.getBoundingClientRect().top)
            }
            resolve()
          },
          { capture: true, once: true },
        )
      })
      return { overlay, positions, done }
    })
    await target.click({
      button: 'right',
      position: target === summary ? { x: 8, y: 10 } : undefined,
    })
    const { positions, reused } = await trace.evaluate(async (result) => {
      await result.done
      return { positions: result.positions, reused: result.overlay.isConnected }
    })
    await trace.dispose()
    expect(reused).toBe(true)
    const start = positions[0]!
    const end = positions.at(-1)!
    expect(Math.abs(end - start)).toBeGreaterThan(8)
    const low = Math.min(start, end)
    const high = Math.max(start, end)
    expect(positions.some((y) => y > low + 2 && y < high - 2)).toBe(true)
  }
})

test('a folded summary deletes work across messages and segments, including the linked report', async ({ page }) => {
  await page.setViewportSize({ width: 1200, height: 1000 })
  await page.goto(
    '/?fixture=notes&id=notes&backgrounds&deleteSteps&workSummaryDelete',
  )
  const summary = page.getByRole('button', {
    name: /Expand work: Read 3 files/,
  })
  const detail = page
    .locator('[data-work-id]')
    .filter({ hasText: 'continued.md' })
  const final = page.getByText('Final step', { exact: true })
  const report = page.getByRole('button', { name: 'Shell job finished' })
  const highlight = page.locator('[data-slot="message-highlight"]')
  await expect(
    page.getByRole('button', { name: 'Toggle latest thinking' }),
  ).toBeVisible()
  await expect(report).toBeVisible()

  await summary.click()
  await expect(detail).toBeVisible()
  await expect(
    detail.locator('[data-slot="virtualized-row-transition"]'),
  ).not.toHaveAttribute('data-state')
  await page
    .getByRole('button', { name: /Collapse work: Read 3 files/ })
    .click({ button: 'right' })
  const deleteMenu = page.getByRole('menuitem', { name: 'Delete', exact: true })
  await deleteMenu.hover()
  const groupAction = page.getByRole('menuitem', {
    name: 'Delete Group',
    exact: true,
  })
  await expect(groupAction).toBeVisible()
  await expect(
    page.getByRole('menuitem', { name: 'Delete Message', exact: true }),
  ).toBeVisible()
  await expect(highlight).toHaveCount(1)
  await expect
    .poll(async () => {
      const box = await highlight.boundingBox()
      const child = await detail.boundingBox()
      const next = await final.boundingBox()
      return Boolean(
        box
          && child
          && next
          && box.y + box.height >= child.y + child.height - 1
          && box.y + box.height < next.y,
      )
    })
    .toBe(true)

  await page.keyboard.press('Escape')
  await page
    .getByRole('button', { name: /Collapse work: Read 3 files/ })
    .click()
  await expect(detail).toHaveCount(0)
  await summary.click({ button: 'right' })
  await expect(highlight).toHaveCount(1)
  await deleteMenu.hover()
  await groupAction.click()
  const dialog = page.getByRole('alertdialog', {
    name: 'Delete this work group?',
  })
  await dialog.getByRole('button', { name: 'Delete', exact: true }).click()
  await expect(dialog).toHaveCount(0)
  await page.reload()
  await expect(page.getByText('Keep prefix', { exact: true })).toBeVisible()
  await expect(final).toBeVisible()
  await expect(report).toHaveCount(0)
  await expect(
    page.getByText('Content for sibling', { exact: true }),
  ).toBeVisible()
  await expect(
    page.getByText('Content for next-sender', { exact: true }),
  ).toBeVisible()
  await expect(page.getByRole('button', { name: /Expand work/ })).toHaveCount(0)
  await page.getByRole('button', { name: 'Toggle latest thinking' }).click()
  await expect(page.getByText('Investigating the bundled steps.')).toBeVisible()
})

test('Delete all on a work summary starts at the earliest grouped step', async ({ page }) => {
  await page.setViewportSize({ width: 1200, height: 1000 })
  await page.goto(
    '/?fixture=notes&id=notes&backgrounds&deleteSteps&workSummaryDelete',
  )
  await page
    .getByRole('button', { name: /Expand work: Read 3 files/ })
    .click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Delete', exact: true }).hover()
  await page
    .getByRole('menuitem', { name: 'Delete Group', exact: true })
    .click()
  const dialog = page.getByRole('alertdialog', {
    name: 'Delete this work group?',
  })
  await dialog.getByRole('button', { name: 'Delete all', exact: true }).click()
  await expect(dialog).toHaveCount(0)
  await page.reload()
  await expect(page.getByText('Keep prefix', { exact: true })).toBeVisible()
  await expect(page.getByText('Final step', { exact: true })).toHaveCount(0)
  await expect(
    page.getByText('Content for sibling', { exact: true }),
  ).toHaveCount(0)
  await expect(page.getByRole('button', { name: /Expand work/ })).toHaveCount(0)
})

test('a folded summary at the session tail offers only the group deletion', async ({ page }) => {
  await page.goto(
    '/?fixture=notes&id=notes&backgrounds&deleteSteps&workSummaryDelete&workAtTail',
  )
  const summary = page.getByRole('button', {
    name: /Expand work: Read 3 files/,
  })
  await summary.click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Delete', exact: true }).hover()
  await page
    .getByRole('menuitem', { name: 'Delete Group', exact: true })
    .click()
  const dialog = page.getByRole('alertdialog', {
    name: 'Delete this work group?',
  })
  await expect(
    dialog.getByRole('button', { name: 'Delete all' }),
  ).toHaveCount(0)
  await dialog.getByRole('button', { name: 'Delete', exact: true }).click()
  await expect(dialog).toHaveCount(0)
  await page.reload()
  await expect(page.getByText('Keep prefix', { exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: /Expand work/ })).toHaveCount(0)
  const survivors = await page.evaluate(() => {
    const saved: { _id: string }[] = JSON.parse(
      sessionStorage.getItem('delete-steps-transcript')!,
    )
    return saved.map(({ _id }) => _id)
  })
  expect(survivors).toEqual(['earlier', 'work'])
})

test('Delete all on the final block reaches a later message outside the window', async ({ page }) => {
  await page.setViewportSize({ width: 1200, height: 1000 })
  await page.goto(
    '/?fixture=notes&id=notes&backgrounds&deleteSteps&unloadedDeleteTail',
  )
  await expect(
    page.getByText('Content for sibling', { exact: true }),
  ).toHaveCount(0)
  await page.getByText('Final step', { exact: true }).click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Delete', exact: true }).hover()
  await page.getByRole('menuitem', { name: 'Delete Block' }).click()
  await page
    .getByRole('alertdialog')
    .getByRole('button', { name: 'Delete all', exact: true })
    .click()
  await expect(page.getByRole('alertdialog')).toHaveCount(0)
  await page.goto('/?fixture=notes&id=notes&backgrounds&deleteSteps')
  await expect(page.getByText('Keep prefix', { exact: true })).toBeVisible()
  await expect(page.getByText('Final step', { exact: true })).toHaveCount(0)
  await expect(
    page.getByText('Content for sibling', { exact: true }),
  ).toHaveCount(0)
})

test('a rejected final message deletion closes the dialog and restores the message', async ({ page }) => {
  await page.setViewportSize({ width: 1200, height: 1000 })
  const completeDeletion = await holdMessageDeletion(page)
  const message = page.getByText('Content for sibling', { exact: true })
  const dialog = page.getByRole('alertdialog', { name: 'Delete this message?' })
  try {
    await message.click({ button: 'right' })
    await page.getByRole('menuitem', { name: 'Delete Message' }).click()
    await expect(dialog.getByRole('button', { name: 'Delete all' })).toHaveCount(0)
    await dialog.getByRole('button', { name: 'Delete', exact: true }).click()
    await expect(dialog).toHaveCount(0)
    await expect(message).toHaveCount(0)
  } finally {
    completeDeletion(409)
  }
  await expect(message).toBeVisible()
  const alert = page.locator('[data-slot="chat-dock-alert"]').getByRole('alert')
  await expect(alert).toHaveText('Message deletion rejected')
  await expect(alert).toBeInViewport()
  await alert.getByRole('button', { name: 'Dismiss error' }).click()
  await expect(alert).toHaveCount(0)
})

test('a rejected range restores the transcript and shows a chat alert', async ({ page }) => {
  await page.setViewportSize({ width: 1200, height: 1000 })
  const completeDeletion = await holdMessageDeletion(page, '&busyDelete')
  const final = page.getByText('Final step', { exact: true })
  const sibling = page.getByText('Content for sibling', { exact: true })
  const dialog = page.getByRole('alertdialog')
  try {
    await final.click({ button: 'right' })
    await page.getByRole('menuitem', { name: 'Delete', exact: true }).hover()
    await page.getByRole('menuitem', { name: 'Delete Block' }).click()
    await dialog.getByRole('button', { name: 'Delete all', exact: true }).click()
    await expect(dialog).toHaveCount(0)
    await expect(final).toHaveCount(0)
    await expect(sibling).toHaveCount(0)
  } finally {
    completeDeletion(200)
  }
  const alert = page.locator('[data-slot="chat-dock-alert"]').getByRole('alert')
  await expect(alert).toHaveText('Session is busy')
  await expect(alert).toBeInViewport()
  await expect(final).toBeVisible()
  await expect(sibling).toBeVisible()
})

test('a rejected work group deletion restores the folded steps', async ({ page }) => {
  await page.setViewportSize({ width: 1200, height: 1000 })
  const completeDeletion = await holdMessageDeletion(page, '&workSummaryDelete')
  const summary = page.getByRole('button', { name: /Expand work: Read 3 files/ })
  const prefix = page.getByText('Keep prefix', { exact: true })
  const final = page.getByText('Final step', { exact: true })
  const dialog = page.getByRole('alertdialog', { name: 'Delete this work group?' })
  try {
    await summary.click({ button: 'right' })
    await page.getByRole('menuitem', { name: 'Delete', exact: true }).hover()
    await page.getByRole('menuitem', { name: 'Delete Group' }).click()
    await dialog.getByRole('button', { name: 'Delete', exact: true }).click()
    await expect(dialog).toHaveCount(0)
    await expect(summary).toHaveCount(0)
    await expect(prefix).toBeVisible()
    await expect(final).toBeVisible()
  } finally {
    completeDeletion(409)
  }
  await expect(summary).toBeVisible()
  await expect(page.locator('[data-slot="chat-dock-alert"]').getByRole('alert'))
    .toHaveText('Message deletion rejected')
})

test('pads highlights without backgrounds and matches rounded card edges for blocks', async ({ page }) => {
  await page.setViewportSize({ width: 1200, height: 1000 })
  await page.goto('/?fixture=notes&id=notes&groupedReply=notes')
  const nextText = page.getByText('Content for next', { exact: true })
  const nextHeader = page
    .locator(row('next', 'header'))
    .locator('[data-slot="message-header"]')
  await nextText.click({ button: 'right' })
  const highlight = page.locator('[data-slot="message-highlight"]')
  await expect(highlight).toHaveCount(1)
  const messageBox = (await highlight.boundingBox())!
  const headerBox = (await nextHeader.boundingBox())!
  const textBox = (await nextText.boundingBox())!
  expect(messageBox.y).toBeLessThanOrEqual(headerBox.y - 10)
  expect(messageBox.y + messageBox.height).toBeGreaterThanOrEqual(
    textBox.y + textBox.height + 10,
  )
  expect(messageBox.x).toBeLessThanOrEqual(textBox.x - 10)
  expect(messageBox.x + messageBox.width).toBeGreaterThanOrEqual(
    textBox.x + textBox.width + 10,
  )

  await page.goto('/?fixture=notes&id=notes&backgrounds&deleteSteps')
  const background = page.locator(surface('work'))
  const card = (await background.boundingBox())!
  const radius = await background.evaluate(
    (element) => getComputedStyle(element).borderRadius,
  )

  await page.getByText('Keep prefix', { exact: true }).click({ button: 'right' })
  await expect(highlight).toHaveCSS('border-radius', `${radius} ${radius} 0px 0px`)
  expect((await highlight.boundingBox())!.y).toBeCloseTo(card.y, 0)

  await page.keyboard.press('Escape')
  await expect(highlight).toHaveCount(0)
  await page.getByText('Final step', { exact: true }).click({ button: 'right' })
  await expect(highlight).toHaveCSS('border-radius', '0px')

  await page.keyboard.press('Escape')
  await expect(highlight).toHaveCount(0)
  await page
    .getByText('Content for sibling', { exact: true })
    .click({ button: 'right' })
  await expect(highlight).toHaveCSS('border-radius', `0px 0px ${radius} ${radius}`)
  const bottomHighlight = (await highlight.boundingBox())!
  expect(bottomHighlight.y + bottomHighlight.height).toBeCloseTo(
    card.y + card.height,
    0,
  )

  await page.keyboard.press('Escape')
  await page.getByText('Appearance', { exact: true }).click()
  await page.getByRole('switch', { name: 'Message backgrounds' }).click()
  await page.getByRole('button', { name: 'Save appearance' }).click()
  await expect(page.locator(bounds)).toHaveCount(0)

  const workSummary = page.getByRole('button', { name: /Expand work/ })
  await workSummary.click({ button: 'right' })
  await expect(highlight).toHaveCount(1)
  const workHighlight = (await highlight.boundingBox())!
  const workBox = (await workSummary.boundingBox())!
  expect(workHighlight.y).toBeLessThanOrEqual(workBox.y - 10)
  expect(workHighlight.y + workHighlight.height).toBeGreaterThanOrEqual(
    workBox.y + workBox.height + 10,
  )
  expect(workHighlight.x).toBeLessThan(workBox.x)
  expect(workHighlight.x + workHighlight.width).toBeGreaterThan(
    workBox.x + workBox.width,
  )
})

test('highlights only the link while hovering Copy Link', async ({ page }) => {
  await page.setViewportSize({ width: 1200, height: 1000 })
  await page.goto('/?fixture=notes&id=notes&backgrounds&composer')
  const editor = page.locator('[data-slot="editor"]')
  await editor.click()
  await page.keyboard.type('Read https://example.test/harness-optimization now')
  await page.getByRole('button', { name: 'Send', exact: true }).click()

  const link = page.getByRole('link', {
    name: 'https://example.test/harness-optimization',
  })
  await expect(link).toBeVisible()
  const linkBox = (await link.boundingBox())!

  await link.click({ button: 'right' })
  const highlight = page.locator('[data-slot="message-highlight"]')
  await expect(highlight).toHaveCount(1)
  const initialBox = (await highlight.boundingBox())!
  expect(initialBox.width).toBeGreaterThan(linkBox.width + 40)

  await page.getByRole('menuitem', { name: 'Copy Link', exact: true }).hover()
  await expect
    .poll(async () => {
      const box = await highlight.boundingBox()
      if (!box) return null
      return [
        Math.round(linkBox.x - box.x),
        Math.round(linkBox.y - box.y),
        Math.round(box.x + box.width - (linkBox.x + linkBox.width)),
        Math.round(box.y + box.height - (linkBox.y + linkBox.height)),
      ]
    })
    .toEqual([4, 2, 4, 2])

  await page.getByRole('menuitem', { name: 'Reply', exact: true }).hover()
  await expect
    .poll(async () => Math.round((await highlight.boundingBox())?.width ?? 0))
    .toBe(Math.round(initialBox.width))
})
