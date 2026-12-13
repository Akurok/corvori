import { expect, type Locator, test } from '@playwright/test'

import { expectAnchoredExpansion } from '../../transcript-expansion'

test('reviews a live plan, edits it inline, and deletes an older plan block', async ({ page }) => {
  await page.setViewportSize({ width: 1100, height: 950 })
  await page.goto('/?fixture=notes&id=notes&livePlan&composer&rejectPlanSave')
  const cards = page.locator('[data-slot="plan-block"]')
  const current = cards.last()
  const approve = current.getByRole('button', { name: 'Approve', exact: true })
  await expect(cards).toHaveCount(2)
  await expect(current.getByText('Live draft', { exact: true })).toBeVisible()
  await expect(approve).toBeDisabled()
  await page.evaluate(() => window.dispatchEvent(new Event('update-fixture-plan')))
  await expect(cards).toHaveCount(2)
  await expect(current.getByText('Updated draft', { exact: true })).toBeVisible()
  await page.evaluate(() => window.dispatchEvent(new Event('finish-fixture-plan')))
  await expect(approve).toBeEnabled()

  const composer = page.locator('[data-slot="chat-box"] [contenteditable="true"]')
  await composer.fill('Please verify the details.')
  await composer.press('Enter')
  await expect(page.getByText('Please verify the details.', { exact: true }))
    .toBeVisible()
  await expect(approve).toBeEnabled()

  await cards.first().getByRole('button', { name: 'Plan', exact: true }).locator('..')
    .click({ button: 'right' })
  await expect(page.getByRole('menuitem', { name: 'Edit Plan' })).toHaveCount(0)
  await page.getByRole('menuitem', { name: 'Delete Block' }).click()
  await page.getByRole('alertdialog').getByRole('button', { name: 'Delete', exact: true })
    .click()
  await expect(cards).toHaveCount(1)
  await expect(page.getByText('Content for old-review')).toBeVisible()

  await current.click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Edit Plan' }).click()
  await expect(approve).toBeDisabled()
  const editor = current.locator('[contenteditable="true"]')
  await editor.fill('Ready for implementation.')
  const save = current.getByRole('button', { name: 'Save', exact: true })
  await save.click()
  await expect(page.getByText('Could not save the plan', { exact: true })).toBeVisible()
  await expect(editor).toHaveText('Ready for implementation.')
  await expect(approve).toBeDisabled()
  await save.click()
  await expect(current.getByText('Ready for implementation.')).toBeVisible()
  await approve.click()
  await expect(page.locator('body')).toHaveAttribute('data-approved-plan',
    'Ready for implementation.')
  await expect(approve).toHaveCount(0)
  await expect(page.getByText('Content for implementation')).toBeVisible()
})

test('shows plan snapshots and the presented plan with work collapsed', async ({ page }) => {
  await page.setViewportSize({ width: 1100, height: 950 })
  await page.goto('/?fixture=notes&id=notes&planTranscript&composer')
  const work = page.getByRole('button', { name: /^Expand work: Read 1 file/ })
  await expect(work).toHaveAttribute('aria-expanded', 'false')
  const prompt = page.getByText('Content for plan-request', { exact: true })
  const draft = page.getByText('Plan (draft)', { exact: true })
  const presented = page.locator('[data-slot="plan-block"]')
  const approved = page.getByText('Plan (approved)', { exact: true })
  const mode = page.getByRole('button', { name: 'Plan mode', exact: true })
  await expect(draft).toBeVisible()
  await expect(prompt).toBeVisible()
  await page.getByRole('button', { name: 'Expand 2 notes' }).click()
  await expect(mode).toBeVisible()
  expect((await mode.boundingBox())!.y).toBeGreaterThan(
    (await prompt.boundingBox())!.y,
  )
  await expect(page.getByRole('button', { name: 'Skills updated' }))
    .toBeVisible()
  await expect(presented.getByText('Original plan', { exact: true })).toBeVisible()
  await expect(presented).toBeVisible()
  await expect(approved).toBeVisible()
})

test('shows the draft plan while its presentation is awaiting approval', async ({ page }) => {
  await page.goto('/?fixture=notes&id=notes&planTranscript&composer&planApproval')
  const work = page.getByRole('button', { name: /^Expand work: Read 1 file/ })
  await expect(work).toHaveAttribute('aria-expanded', 'false')
  const plan = page.locator('[data-slot="plan-block"]')
  await expect(plan.getByText('Original plan', { exact: true })).toBeVisible()
  await expect(plan.getByRole('button', { name: 'Approve', exact: true })).toBeEnabled()
})

test('keeps plan edits in work and presents the plan as a separate preview', async ({ page }) => {
  await page.setViewportSize({ width: 1100, height: 950 })
  await page.goto('/?fixture=notes&id=notes&planTranscript&composer&planWrites')
  const work = page.locator('[data-slot="work-block"]')
  const presented = page.locator('[data-slot="plan-block"]')
  const header = presented.getByRole('button', { name: 'Plan', exact: true })
  await expect(work).toHaveCount(2)
  const bounds = await Promise.all(
    [work.first(), presented, work.last()].map((item) => item.boundingBox()),
  )
  expect(bounds[0]!.y).toBeLessThan(bounds[1]!.y)
  expect(bounds[1]!.y).toBeLessThan(bounds[2]!.y)
  await expect(header).toHaveAttribute('aria-expanded', 'false')
  const chevron = header.locator('svg').last()
  await expect(chevron).toHaveCSS('opacity', '0')
  await header.hover()
  await expect(chevron).toHaveCSS('opacity', '1')

  const expand = presented.getByRole('button', { name: 'Expand', exact: true })
  const previewHeight = (await presented.boundingBox())!.height
  await expand.click()
  await expect(header).toHaveAttribute('aria-expanded', 'true')
  await expect.poll(async () => (await presented.boundingBox())!.height)
    .toBeGreaterThan(previewHeight)
  await expect(presented.getByRole('button', { name: 'Collapse' })).toBeVisible()
  await header.click()
  await expect(expand).toHaveAttribute('aria-expanded', 'false')

  await work.first().click()
  const thought = page.getByRole('button', { name: 'Thought for 7.0s' })
  const failed = page.getByRole('button', { name: 'Planning failed' })
  const saved = page.locator('[data-tool-call-id="plan-write"] [data-block-trigger]')
  await expect(thought).toBeVisible()
  await expect(page.locator('[data-tool-call-id="edit-plan"]')).toHaveText('Planning')
  await expect(page.locator('[data-tool-call-id="after-plan"]')).toHaveCount(0)

  const iconX = async (trigger: Locator) =>
    (await trigger.locator('svg').first().boundingBox())!.x

  const thoughtX = await iconX(thought)
  expect(await iconX(failed)).toBeCloseTo(thoughtX, 0)
  expect(await iconX(saved)).toBeCloseTo(thoughtX, 0)
})

test('keeps old names in the transcript and search while avatars update', async ({ page }) => {
  await page.route('**/avatar-*.svg', (route) =>
    route.fulfill({
      contentType: 'image/svg+xml',
      body:
        '<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"><rect width="32" height="32" fill="green"/></svg>',
    }))
  await page.goto('/?fixture=notes&id=notes&liveAuthors')

  const header = page
    .locator('[data-slot="message-header"]')
    .filter({ hasText: 'Original author' })
  await expect(header.locator('img')).toHaveAttribute(
    'src',
    /avatar-before\.svg$/,
  )
  const quote = page.locator('[data-slot="reply-quote"]')
  await expect(quote).toContainText('Original author')

  await page.keyboard.press('Control+Shift+f')
  const search = page.getByRole('dialog', { name: 'Search messages' })
  await search.getByRole('textbox').fill('answer')
  await expect(search.getByText('Original author')).toBeVisible()

  await page.evaluate(() => window.dispatchEvent(new Event('rename-fixture-author')))
  await expect(search.getByText('Original author')).toBeVisible()
  await expect(search.locator('img')).toHaveAttribute(
    'src',
    /avatar-after\.svg$/,
  )
  await page.keyboard.press('Escape')
  const composer = page.locator('[data-slot="editor"]')
  await expect(composer).toBeFocused()

  await expect(header.locator('img')).toHaveAttribute(
    'src',
    /avatar-after\.svg$/,
  )
  await expect(quote).toContainText('Original author')

  const options = (name: string) =>
    page.getByRole('button', { name: `Options for ${name}` })
  const edit = page.getByRole('menuitem', { name: 'Edit...', exact: true })
  await options('Renamed author').click()
  await edit.click()
  const editor = page.getByRole('dialog', { name: 'Edit session profile' })
  const name = editor.getByRole('textbox', { name: 'Name' })
  await expect(name).toHaveValue('Renamed author')
  await name.fill('Only in this session')
  await editor.getByRole('button', { name: 'Save' }).click()
  await expect(composer).toBeFocused()
  await options('Only in this session').waitFor()
  await page.evaluate(() =>
    window.dispatchEvent(new Event('send-fixture-author-message'))
  )
  const newHeader = page
    .locator('[data-slot="message-header"]')
    .filter({ hasText: 'Only in this session' })
  await expect(newHeader).toBeVisible()
  await expect(header).toBeVisible()
  await options('Only in this session').click()
  await edit.click()
  await expect(name).toHaveValue('Only in this session')
  await name.clear()
  await expect(name).toHaveAttribute('placeholder', 'Anonymous')
  await editor.getByRole('button', { name: 'Save' }).click()
  await expect(composer).toBeFocused()
  await options('Anonymous').click()
  await edit.click()
  await expect(name).toHaveValue('')
  await expect(name).toHaveAttribute('placeholder', 'Anonymous')
  await editor.getByRole('button', { name: 'Cancel' }).click()
  await expect(newHeader).toBeVisible()
  await expect(quote).toContainText('Original author')
})

test('the participant menu removes members and unlinks agents', async ({ page }) => {
  await page.goto('/?fixture=notes&id=notes&liveAuthors')

  const guestOptions = page.getByRole('button', { name: 'Options for Guest' })
  await guestOptions.click()
  const menu = page.getByRole('menu')
  const remove = menu.getByRole('menuitem', { name: 'Remove' })
  await expect(menu.getByRole('menuitem', { name: 'Edit...' })).toHaveCount(0)
  await remove.click()
  const confirmation = page.getByRole('alertdialog', { name: 'Remove member?' })
  await confirmation.getByRole('button', { name: 'Cancel' }).click()
  await guestOptions.click()
  await remove.click()
  await confirmation.getByRole('button', { name: 'Remove' }).click()
  await expect(guestOptions).toHaveCount(0)

  const agentOptions = page.getByRole('button', {
    name: 'Options for Original author',
  })
  await agentOptions.click()
  await expect(menu.getByRole('menuitem', { name: 'Edit...' })).toBeVisible()
  await remove.click()
  await expect(agentOptions).toHaveCount(0)
  await expect(page.getByRole('combobox', { name: 'Link agent' })).toBeVisible()
})

test('a long compaction summary grows downward at the bottom', async ({ page }) => {
  await page.setViewportSize({ width: 1100, height: 600 })
  await page.goto('/?fixture=notes&id=notes&compaction&composer')
  const composer = page.locator('[data-slot="chat-box"]')
  await expect(composer).toBeInViewport({ ratio: 1 })
  const summary = page.getByRole('button', { name: /^Summary\b/ })
  await expect(summary).toBeInViewport({ ratio: 1 })
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          scrollY > 0
          && document.documentElement.scrollHeight - scrollY - innerHeight <= 1,
      )
    )
    .toBe(true)
  expect((await summary.boundingBox())!.y).toBeGreaterThan(120)

  await expectAnchoredExpansion(summary, 'top')
  const paragraphs = page.getByText('Summary of the completed work.', {
    exact: true,
  })
  await expect(summary).toBeInViewport({ ratio: 1 })
  await expect(paragraphs.first()).toBeInViewport()
})

test('opens a lone thought directly from the sender header', async ({ page }) => {
  await page.goto('/?fixture=notes&id=notes&thinkingWork=single')

  const header = page.getByRole('button', { name: 'Toggle latest thinking' })
  await expect(
    header.getByText('Thought for 10.0s', { exact: true }),
  ).toBeVisible()
  await expect(
    page.getByText('Thought for 10.0s', { exact: true }),
  ).toHaveCount(1)
  await expect(page.locator('[data-slot="work-block"]')).toHaveCount(0)
  await expect(page.locator('[data-slot="reasoning-block"]')).toHaveCount(0)
  const message = page.getByText('Finished thinking.')
  await expect(message).toBeVisible()
  await header.click()
  await expect(header).toHaveAttribute('aria-expanded', 'true')
  await expect(page.getByText('First thinking block.')).toBeVisible()
})

test('the avatar menu highlights the full sender group with backgrounds on and off', async ({ page }) => {
  await page.setViewportSize({ width: 1600, height: 900 })
  await page.goto('/?fixture=notes&id=notes&groupedReply&backgrounds')
  const headers = page.locator('[data-slot="message-header"]')
  const avatar = headers.first().locator('[data-slot="avatar"]')
  const backgrounds = page.locator('[data-slot="message-background"]')
  const highlight = page.locator('[data-slot="message-highlight"]')
  const answer = page.getByText('Content for answer', { exact: true })
  const followup = page.getByText('Content for followup', { exact: true })
  await expect(headers).toHaveCount(2)
  await expect
    .poll(() => bottomOf(backgrounds.first()))
    .toBeGreaterThan(await bottomOf(followup))

  await avatar.click({ button: 'right' })
  await expect(
    page.getByRole('menuitem', { name: 'Copy Message' }),
  ).toBeVisible()
  await expect(highlight).toHaveCount(1)
  await expect
    .poll(() => bottomOf(highlight))
    .toBeGreaterThanOrEqual(await bottomOf(answer))
  const outline = (await highlight.boundingBox())!
  const background = (await backgrounds.first().boundingBox())!
  const body = (await answer.boundingBox())!
  const avatarBox = (await avatar.boundingBox())!
  expect(outline.x).toBeCloseTo(background.x, 0)
  expect(outline.y).toBeCloseTo(background.y, 0)
  expect(outline.width).toBeCloseTo(background.width, 0)
  expect(outline.x).toBeGreaterThanOrEqual(avatarBox.x + avatarBox.width)
  expect(outline.x + outline.width).toBeGreaterThanOrEqual(body.x + body.width)
  expect(await bottomOf(highlight)).toBeGreaterThanOrEqual(
    await bottomOf(followup),
  )

  await page.keyboard.press('Escape')
  await expect(highlight).toHaveCount(0)
  await page.getByText('Appearance', { exact: true }).click()
  await page.getByRole('switch', { name: 'Message backgrounds' }).click()
  await page.getByRole('button', { name: 'Save appearance' }).click()
  await expect(backgrounds).toHaveCount(0)

  await avatar.click({ button: 'right' })
  await expect
    .poll(() => bottomOf(highlight))
    .toBeGreaterThanOrEqual(await bottomOf(answer))
  expect((await highlight.boundingBox())!.x).toBeLessThanOrEqual(
    (await avatar.boundingBox())!.x + 1,
  )
  expect(await bottomOf(highlight)).toBeGreaterThanOrEqual(
    await bottomOf(followup),
  )
})

test('leading, intervening and trailing chips share nearby message backgrounds', async ({ page }) => {
  await page.setViewportSize({ width: 1200, height: 900 })
  await page.goto('/?fixture=notes&id=notes&groupedReply=notes&backgrounds')

  const surfaces = page.locator('[data-slot="message-background"]')
  const surface = (id: string) =>
    surfaces.and(page.locator(`[data-palette-message-id="${id}"]`))
  const answerSurface = surface('answer')
  const nextSurface = surface('next')
  const chip = (id: string) =>
    page.locator(`[data-slot="hidden-chip"][data-message-id="${id}"]`)
  const stack = page.locator('[data-slot="note-group-block"]')
  await expect(surfaces).toHaveCount(2)
  await expectInsideSurface(chip('leading-note'), answerSurface)
  await expectInsideSurface(chip('middle-note'), answerSurface)
  await expectInsideSurface(stack, nextSurface)

  const surfaceSelector = '[data-palette-message-id="next"]'
  const opening = await sampleNoteGroupPadding(stack, surfaceSelector)
  expect(opening.length).toBeGreaterThan(1)
  expect(Math.min(...opening)).toBeGreaterThanOrEqual(opening[0]! - 1)
  await expectInsideSurface(chip('trailing-note'), nextSurface)
  await expectInsideSurface(chip('last-note'), nextSurface)
  await chip('last-note').getByRole('button').click()
  await expectInsideSurface(
    chip('last-note').getByText('Content for last-note'),
    nextSurface,
  )

  const closing = await sampleNoteGroupPadding(stack, surfaceSelector)
  expect(Math.min(...closing)).toBeGreaterThanOrEqual(opening[0]! - 1)
  expect(closing.at(-1)).toBeCloseTo(opening[0]!, 0)
  await expect(chip('last-note')).toHaveCount(0)
})

async function sampleNoteGroupPadding(trigger: Locator, surfaceSelector: string) {
  return trigger.evaluate(async (element, selector) => {
    const surface = document.querySelector(selector)!
    const transcript = element.closest('[data-slot="transcript-window"]')!
    const gap = () =>
      surface.getBoundingClientRect().bottom
      - element.getBoundingClientRect().bottom
    const samples = [gap()]
    ;(element as HTMLButtonElement).click()
    do {
      await new Promise<void>((resolve) => {
        requestAnimationFrame(() => setTimeout(resolve, 0))
      })
      samples.push(gap())
    } while (
      transcript.querySelector(
        '[data-note-group-id] [data-slot="virtualized-row-transition"][data-state]',
      )
    )
    return samples
  }, surfaceSelector)
}

async function expectInsideSurface(content: Locator, surface: Locator) {
  await expect(content).toBeVisible()
  await expect.poll(async () => {
    const box = await content.boundingBox()
    const background = await surface.boundingBox()
    if (!box || !background) return false
    const bottom = box.y + box.height
    return box.y > background.y && bottom < background.y + background.height
  }).toBe(true)
}

test('a gap within a sender group opens the nearest message menu', async ({ page }) => {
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
  await page.goto('/?fixture=notes&id=notes&groupedReply&backgrounds')
  const answer = page.getByText('Content for answer', { exact: true })
  const followup = page.getByText('Content for followup', { exact: true })
  const messageRow = (text: Locator) =>
    text.locator('xpath=ancestor::*[@data-slot="message-row"]')
  await followup.click({ trial: true })

  const answerEnd = await bottomOf(messageRow(answer))
  const next = (await messageRow(followup).boundingBox())!
  const gap = next.y - answerEnd
  expect(gap).toBeGreaterThan(4)
  const upper = {
    x: Math.round(next.x + 20),
    y: Math.round(answerEnd + gap / 4),
  }
  const lower = { x: upper.x + 5, y: Math.round(next.y - gap / 4) }
  const openAt = ({ x, y }: typeof upper) => page.mouse.click(x, y, { button: 'right' })
  const menu = page.getByRole('menu')
  const copy = menu.getByRole('menuitem', { name: 'Copy Message' })
  const highlight = page.locator('[data-slot="message-highlight"]')

  await openAt(upper)
  await expect(copy).toBeVisible()
  await expect(highlight).toHaveCount(1)
  expect(await bottomOf(highlight)).toBeLessThan(await bottomOf(followup))
  // Reopen over the lower half even when it is covered by the current popup.
  await expect
    .poll(() =>
      menu.evaluate(
        (popup, { x, y }) => popup.contains(document.elementFromPoint(x, y)),
        lower,
      )
    )
    .toBe(true)
  await openAt(lower)
  await expect(highlight).toHaveCount(1)
  await expect
    .poll(async () => (await highlight.boundingBox())?.y)
    .toBeGreaterThan((await answer.boundingBox())!.y)
  await copy.click()
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(
    'Content for followup',
  )

  const background = page.locator('[data-slot="message-background"]').first()
  const edge = (await background.boundingBox())!.x + 2
  await openAt({ x: edge, y: upper.y })
  await copy.click()
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(
    'Content for answer',
  )
  await openAt({ x: edge, y: lower.y })
  await copy.click()
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(
    'Content for followup',
  )

  const nextHeader = page.locator('[data-slot="message-header"]').last()
  const nextHeaderTop = (await nextHeader.boundingBox())!.y
  const followupEnd = await bottomOf(messageRow(followup))
  await openAt({ x: upper.x, y: followupEnd + 14 })
  await expect(copy).toBeVisible()
  await page.keyboard.press('Escape')

  await page.keyboard.down('Shift')
  await openAt(lower)
  await page.keyboard.up('Shift')
  await expect(menu).toHaveCount(0)

  await openAt({ x: upper.x, y: (followupEnd + nextHeaderTop) / 2 })
  await expect(menu).toHaveCount(0)
})

test('the thinking header stays compact until Delete Message is previewed', async ({ page }) => {
  await page.goto('/?fixture=notes&id=notes&thinkingWork=single')
  const header = page.locator('[data-slot="message-header"]')
  const highlight = page.locator('[data-slot="message-highlight"]')
  const footer = page.locator('[data-slow="message-footer"]')

  await header.locator('[data-slot="avatar"]').click({ button: 'right' })
  await expect(footer).toBeVisible()
  await expect
    .poll(() => bottomOf(highlight))
    .toBeGreaterThanOrEqual(await bottomOf(footer))
  await page.keyboard.press('Escape')
  await expect(highlight).toHaveCount(0)

  const thought = header.getByRole('button', { name: 'Toggle latest thinking' })
  const label = thought.locator('..')
  const labelBox = (await label.boundingBox())!
  const rowBox = (await header
    .locator('xpath=ancestor::*[@data-slot="message-row"]')
    .boundingBox())!
  async function isCompact() {
    const box = await highlight.boundingBox()
    return Boolean(
      box
        && box.x <= labelBox.x
        && box.x + box.width >= labelBox.x + labelBox.width
        && box.x + box.width < rowBox.x + rowBox.width,
    )
  }

  await thought.click({ button: 'right' })
  const deleteMenu = page.getByRole('menuitem', { name: 'Delete', exact: true })
  const deleteBlock = page.getByRole('menuitem', {
    name: 'Delete Block',
    exact: true,
  })
  const deleteMessage = page.getByRole('menuitem', {
    name: 'Delete Message',
    exact: true,
  })
  await expect(deleteMenu).toHaveAttribute('aria-expanded', 'false')
  await expect(deleteBlock).toHaveCount(0)
  await expect(deleteMessage).toHaveCount(0)
  await expect.poll(isCompact).toBe(true)
  await deleteMenu.click()
  await expect(deleteBlock).toBeVisible()
  await expect.poll(isCompact).toBe(true)
  await deleteMessage.focus()
  await expect
    .poll(() => bottomOf(highlight))
    .toBeGreaterThanOrEqual(await bottomOf(footer))
  await deleteBlock.focus()
  await expect.poll(isCompact).toBe(true)
  await deleteMessage.focus()
  await expect
    .poll(() => bottomOf(highlight))
    .toBeGreaterThanOrEqual(await bottomOf(footer))
  await page.getByRole('menuitem', { name: 'Copy', exact: true }).hover()
  await expect(deleteMenu).toHaveAttribute('aria-expanded', 'false')
  await expect.poll(isCompact).toBe(true)
})

async function bottomOf(locator: Locator) {
  const box = await locator.boundingBox()
  return box ? box.y + box.height : NaN
}

for (const mixed of [false, true]) {
  test(`work sums thinking durations and reveals every thinking block (mixed=${mixed})`, async ({ page }) => {
    await page.goto(
      `/?fixture=notes&id=notes&thinkingWork${mixed ? '&mixedThinking' : ''}`,
    )
    const work = page.locator('[data-slot="work-block"]')
    await expect(work).toHaveText(
      mixed ? 'Read 1 file, thought for 1m12s' : 'Thought for 1m12s',
      { useInnerText: true },
    )
    await expect(
      page.locator('[data-slot="reasoning-highlight"]'),
    ).toContainText('Thought for 1m2s')
    await expect(page.locator('[data-slow="message-footer"]')).toContainText(
      '2m26s',
    )
    const blocks = page.locator('[data-slot="reasoning-block"]')
    await expect(blocks).toHaveCount(0)
    await work.click()
    await expect(blocks).toHaveCount(2)
    await expect(blocks.nth(0)).toContainText('Thought for 10.0s')
    await expect(blocks.nth(1)).toContainText('Thought for 1m2s')
    await blocks.nth(0).getByRole('button').click()
    await blocks.nth(1).getByRole('button').click()
    await expect(blocks.nth(0)).toContainText('First thinking block.')
    await expect(blocks.nth(1)).toContainText('Second thinking block.')
    await work.click()
    await expect(blocks).toHaveCount(0)
    await work.click()
    await expect(blocks.nth(0).getByText('First thinking block.')).toBeVisible()
    await expect(
      blocks.nth(1).getByText('Second thinking block.'),
    ).toBeVisible()
  })
}

function headerGeometry(trigger: Locator) {
  return trigger.evaluate((button) => {
    const header = button.parentElement!.getBoundingClientRect()
    const block = button.closest('[data-open]')!.getBoundingClientRect()
    const { top, left } = button.getBoundingClientRect()
    return {
      height: header.height,
      top: top - block.top,
      left: left - block.left,
    }
  })
}

test('expanding and collapsing todos keeps the header height steady', async ({ page }) => {
  await page.goto('/?fixture=notes&id=notes&todoWork')
  await page.locator('[data-slot="work-block"]').click()
  const trigger = page.getByRole('button', { name: /^Update todos/ })
  const task = page.getByText('Review the changes', { exact: true })
  await expect(trigger).toBeVisible()
  const collapsed = await headerGeometry(trigger)
  await trigger.click()
  await expect(task).toBeVisible()
  await expect
    .poll(async () => (await headerGeometry(trigger)).top)
    .toBeGreaterThan(collapsed.top)
  expect((await headerGeometry(trigger)).height).toBe(collapsed.height)
  const item = await page.getByRole('listitem').boundingBox()
  expect(item!.x).toBeGreaterThan((await trigger.boundingBox())!.x + 20)
  await trigger.click()
  await expect(task).toBeHidden()
  await expect.poll(() => headerGeometry(trigger)).toEqual(collapsed)
})

test('failed tools show a label and keep error details collapsed', async ({ page }) => {
  await page.goto('/?fixture=notes&id=notes&todoWork=malformed')
  await page.locator('[data-slot="work-block"]').click()

  const failures = [
    {
      name: 'write_todo failed',
      error: 'Todo entries must be strings.',
      input: '"task": "Review the changes"',
    },
    {
      name: 'edit_todo failed',
      error: 'Unknown todo status.',
      input: '"status": "constructor"',
    },
    {
      name: 'Read missing.txt failed',
      error: 'The file could not be read.',
    },
    {
      name: 'Read attachment failed',
      error: 'The attachment could not be read.',
    },
  ]
  for (const { name, error, input } of failures) {
    const trigger = page.getByRole('button', { name, exact: true })
    const block = trigger.locator('xpath=ancestor::*[@data-tool-call-id]')
    const detail = block.getByText(error, { exact: true })
    await expect(trigger).toHaveAttribute('aria-expanded', 'false')
    await expect(detail).toBeHidden()
    await trigger.click()
    await expect(detail).toBeVisible()
    if (input) {
      await block.getByRole('button', { name: 'Input', exact: true }).click()
      await block.getByRole('tab', { name: 'Raw', exact: true }).click()
      await expect(block.getByText(input)).toBeVisible()
    }
    await trigger.click()
    await expect(detail).toBeHidden()
  }

  await expect(page.getByText('The todo update failed.')).toBeVisible()
})

test('transcript chevrons reveal on hover and keyboard focus', async ({ page }) => {
  await page.goto('/?fixture=notes&id=notes&fileChanges')
  const work = page.locator('[data-slot="work-block"]')
  const chevron = (trigger: Locator) => trigger.locator('.chat-collapsible-chevron')
  await expect(chevron(work)).toHaveCSS('opacity', '0')
  await expect(chevron(work)).toHaveCSS('transition-property', /opacity/)
  await work.hover()
  await expect(chevron(work)).toHaveCSS('opacity', '1')
  await work.click()

  const first = page.getByRole('button', { name: 'Edited first.ts', exact: true })
  const second = page.getByRole('button', { name: 'Wrote second.ts' })
  await first.hover()
  await expect(chevron(work)).toHaveCSS('opacity', '0')
  await expect(chevron(first)).toHaveCSS('opacity', '1')
  await expect(chevron(second)).toHaveCSS('opacity', '0')

  await page.mouse.move(0, 0)
  await first.focus()
  await page.keyboard.press('Tab')
  await expect(second).toBeFocused()
  await expect(chevron(first)).toHaveCSS('opacity', '0')
  await expect(chevron(second)).toHaveCSS('opacity', '1')

  await page.emulateMedia({ reducedMotion: 'reduce' })
  await expect(chevron(second)).toHaveCSS('transition-duration', '0s')
})

test.describe('touch transcript', () => {
  test.use({ hasTouch: true })

  test('keeps disclosure chevrons visible without hover', async ({ page }) => {
    await page.goto('/?fixture=notes&id=notes&fileChanges')
    const work = page.locator('[data-slot="work-block"]')
    await expect(work.locator('.chat-collapsible-chevron')).toHaveCSS(
      'opacity',
      '1',
    )
    await work.tap()
    await expect(work).toHaveAttribute('aria-expanded', 'true')
  })
})

test('file changes have individual rows and persistent diff toggles', async ({ page }) => {
  await page.goto('/?fixture=notes&id=notes&fileChanges&longFilePath')
  const work = page.locator('[data-slot="work-block"]')
  await work.click()
  await expect(
    page.locator('[data-slot="virtualized-row-transition"][data-state]'),
  ).toHaveCount(0)
  const rows = page.locator('[data-slot="message-group"]').filter({
    has: page.locator('[data-slot="file-change-block"]'),
  })
  await expect(rows).toHaveCount(3)
  const first = rows.nth(0)
  const second = rows.nth(1)
  const firstTrigger = first.getByRole('button', { name: 'Edited first.ts' })
  const secondTrigger = second.getByRole('button', { name: /^Wrote .*second\.ts$/ })
  const path = secondTrigger.getByTitle(/second\.ts$/)
  await expect.poll(() =>
    path.evaluate((element) =>
      element.scrollWidth > element.clientWidth
      && getComputedStyle(element).textOverflow === 'ellipsis'
    )
  ).toBe(true)
  await expect(first.locator('[data-slot="code-container"]')).toBeHidden()
  await expect(second.locator('[data-slot="code-container"]')).toBeHidden()
  const failed = rows.nth(2)
  const failedTrigger = failed.getByRole('button', { name: 'Edit first.ts failed' })
  await expect(failedTrigger).toHaveAttribute('aria-expanded', 'false')
  await expect(failed.getByText('Original text was not found')).toBeHidden()

  const collapsed = await headerGeometry(firstTrigger)
  await firstTrigger.focus()
  await page.keyboard.press('Enter')
  await expect(first.locator('[data-slot="code-container"]')).toBeVisible()
  await expect(first).toContainText('newFirst')
  await expect
    .poll(async () => (await headerGeometry(firstTrigger)).top)
    .toBeGreaterThan(collapsed.top)
  expect((await headerGeometry(firstTrigger)).height).toBe(collapsed.height)
  await expect(second.getByRole('button')).toHaveAttribute(
    'aria-expanded',
    'false',
  )
  await secondTrigger.click()
  await expect(second.locator('[data-slot="code-container"]')).toBeVisible()
  await expect(second).toContainText('newSecond')
  await firstTrigger.click()
  await expect(first.locator('[data-slot="code-container"]')).toBeHidden()
  await expect(first.getByRole('button')).toHaveAttribute(
    'aria-expanded',
    'false',
  )
  await expect(second.getByRole('button')).toHaveAttribute(
    'aria-expanded',
    'true',
  )

  await work.click()
  await expect(rows).toHaveCount(0)
  await work.click()
  await expect(second.getByRole('button')).toHaveAttribute(
    'aria-expanded',
    'true',
  )
  await expect(second).toContainText('newSecond')
})

test('work details grow upward at the bottom', async ({ page }) => {
  await page.setViewportSize({ width: 1100, height: 530 })
  await page.goto('/?fixture=notes&id=notes&fileChanges&longShell')
  const work = page.locator('[data-slot="work-block"]')
  await expect(work).toBeInViewport({ ratio: 1 })
  await expect
    .poll(() =>
      page.evaluate(
        () => document.documentElement.scrollHeight - innerHeight - scrollY,
      )
    )
    .toBeLessThanOrEqual(1)

  const { start, end, frames } = await work.evaluate(async (button) => {
    const start = scrollY
    const frames: { bottomDistance: number; opening: boolean }[] = []
    const deadline = performance.now() + 5000
    let lastHeight = -1
    let stable = 0
    ;(button as HTMLButtonElement).click()
    while (performance.now() < deadline) {
      await new Promise(requestAnimationFrame)
      const opening = Boolean(
        document.querySelector(
          '[data-work-id] [data-slot="virtualized-row-transition"][data-state]',
        ),
      )
      const hasDetails = Boolean(document.querySelector('[data-work-id]'))
      const height = document.documentElement.scrollHeight
      stable = hasDetails && !opening && height === lastHeight ? stable + 1 : 0
      lastHeight = height
      frames.push({ bottomDistance: height - innerHeight - scrollY, opening })
      if (stable >= 8) return { start, end: scrollY, frames }
    }
    throw new Error('The work details did not finish expanding')
  })

  expect(frames.some((frame) => frame.opening)).toBe(true)
  expect(frames.every((frame) => Math.abs(frame.bottomDistance) <= 1)).toBe(
    true,
  )
  expect(end).toBeGreaterThan(start + 20)
})

test('preparing a work summary keeps the existing reply visible in place', async ({ page }) => {
  await page.setViewportSize({ width: 1100, height: 690 })
  await page.goto('/?fixture=notes&id=notes&tailWork')
  const work = page.locator('[data-slot="work-block"]')
  const reply = page
    .getByText('Regression checks passed.', { exact: true })
    .first()
  await expect(work).toBeInViewport({ ratio: 1 })
  await expect(reply).toBeInViewport()

  const { before, preparing } = await samplePreparingWork(work, reply)
  expect(before.visible).toBe(true)
  expect(preparing.visible).toBe(true)
  expect(Math.abs(preparing.top! - before.top!)).toBeLessThanOrEqual(1)
  expect(Math.abs(preparing.scroll - before.scroll)).toBeLessThanOrEqual(1)
  expect(Math.abs(preparing.height - before.height)).toBeLessThanOrEqual(1)
})

test('opening combined work keeps the gap above its reply in place', async ({ page }) => {
  await page.goto('/?fixture=notes&id=notes&groupedWork=reply')
  const work = page.getByRole('button', { name: 'Expand work: Read 1 file' })
  const reply = page.getByText('Reply after combined work.')
  await expect(work).toBeInViewport()
  await expect(reply).toBeInViewport()

  const { before, preparing } = await samplePreparingWork(work, reply)
  expect(preparing.gap).toBeCloseTo(before.gap!, 0)
})

async function samplePreparingWork(work: Locator, reply: Locator) {
  const replyKey = await reply.evaluate((element) =>
    element.closest('[data-row-key]')!.getAttribute('data-row-key')!
  )
  return work.evaluate(async (trigger, key) => {
    const list = trigger.closest('[data-row-key]')!.parentElement!
    const sample = () => {
      const row = list.querySelector(`[data-row-key="${CSS.escape(key)}"]`)
      const content = row?.querySelector('[data-slot="message-group"]')
      const contentTop = content?.getBoundingClientRect().top
      const summaryBottom = trigger.getBoundingClientRect().bottom
      return {
        visible: !!row && getComputedStyle(row).visibility === 'visible',
        top: row?.getBoundingClientRect().top ?? null,
        gap: contentTop === undefined ? null : contentTop - summaryBottom,
        scroll: scrollY,
        height: document.documentElement.scrollHeight,
      }
    }

    const before = sample()
    const preparing = await new Promise<ReturnType<typeof sample>>(
      (resolve) => {
        const observer = new MutationObserver(() => {
          if (!list.querySelector('[data-state="preparing"]')) return
          observer.disconnect()
          resolve(sample())
        })
        observer.observe(list, { childList: true })
        ;(trigger as HTMLButtonElement).click()
      },
    )
    return { before, preparing }
  }, replyKey)
}

for (const phase of ['preparing', 'opening', 'open'] as const) {
  test(`collapsing work at the tail preserves position without bouncing (phase=${phase})`, async ({ page }) => {
    await page.goto('/?fixture=notes&id=notes&tailWork&singleEdit')
    const work = page.locator('[data-slot="work-block"]')
    await expect(work).toBeVisible()
    // Stop auto-follow before setting the starting position.
    await page.mouse.wheel(0, -1)
    await expect
      .poll(() =>
        page.evaluate(() => {
          const bottom = document.documentElement.scrollHeight - innerHeight
          window.scrollTo(0, bottom)
          return bottom - scrollY
        })
      )
      .toBeLessThanOrEqual(1)
    await expect(work).toBeInViewport({ ratio: 1 })

    const { originalY, settledY, distances } = await collapseWorkAtPhase(
      work,
      phase,
    )
    await expect(work).toHaveAttribute('aria-expanded', 'false')
    expect(Math.max(...distances.map(Math.abs))).toBeLessThanOrEqual(1)
    expect(Math.abs(settledY - originalY)).toBeLessThanOrEqual(1)
  })
}

async function collapseWorkAtPhase(
  work: Locator,
  phase: 'preparing' | 'opening' | 'open',
) {
  return work.evaluate(async (trigger, phase) => {
    const button = trigger as HTMLButtonElement
    const list = button.closest('[data-row-key]')!.parentElement!
    const selector = '[data-work-id] [data-slot="virtualized-row-transition"]'
    const rowInPhase = phase === 'open'
      ? `${selector}:not([data-state])`
      : `${selector}[data-state="${phase}"]`
    const originalY = scrollY
    const frame = () => new Promise(requestAnimationFrame)

    // Close in the same rendering cycle that commits the requested phase.
    await new Promise<void>((resolve) => {
      const observer = new MutationObserver(() => {
        if (!list.querySelector(rowInPhase)) return
        observer.disconnect()
        button.click()
        resolve()
      })
      observer.observe(list, {
        attributes: true,
        attributeFilter: ['data-state'],
        childList: true,
        subtree: true,
      })
      button.click()
    })

    const bottomDistance = () =>
      document.documentElement.scrollHeight - innerHeight - scrollY
    const distances = []
    for (let index = 0; index < 45; index++) {
      await frame()
      distances.push(bottomDistance())
    }
    return { originalY, settledY: scrollY, distances }
  }, phase)
}

test('one summary expands both adjacent assistant messages', async ({ page }) => {
  await page.goto('/?fixture=notes&id=notes&groupedWork')
  const work = page.locator('[data-slot="work-block"]')
  await expect(work).toHaveAccessibleName('Expand work: Read 1 file')
  await work.click()
  const details = page.locator('[data-work-id]')
  await expect(details).toHaveCount(2)
  await expect(details.nth(0)).toHaveAttribute('data-message-id', 'first')
  await expect(details.nth(1)).toHaveAttribute('data-message-id', 'second')
  await work.click()
  await expect(details).toHaveCount(0)
})

test('the gap above the next work summary shrinks with the closing details', async ({ page }) => {
  await page.goto('/?fixture=notes&id=notes&groupedWork=separated')
  const first = page.locator('[data-slot="work-block"]').first()
  const detail = page.locator('[data-work-id]')
  const closing = detail.locator('[data-state="closing"]')
  const gap = () => gapAfterWorkSummary(first)
  const collapsedGap = await gap()

  await first.click()
  await expect(detail).toHaveCount(1)
  await expect(detail.locator('[data-state]')).toHaveCount(0)
  expect(await gap()).toBeGreaterThan(collapsedGap)

  await first.click()
  await closing.evaluate((row) => {
    for (const animation of row.getAnimations() as CSSTransition[]) {
      if (animation.transitionProperty === 'opacity') animation.pause()
      else animation.finish()
    }
  })
  await expect.poll(gap).toBeCloseTo(collapsedGap, 0)
  await closing.evaluate((row) => {
    for (const animation of row.getAnimations()) animation.finish()
  })
  await expect(detail).toHaveCount(0)
})

function gapAfterWorkSummary(summary: Locator) {
  return summary.evaluate((button) => {
    const list = button.closest('[data-row-key]')!.parentElement!
    const next = list.querySelectorAll('[data-slot="work-block"]')[1]!
    return (
      next.getBoundingClientRect().top - button.getBoundingClientRect().bottom
    )
  })
}

test('closing work at the expanded bottom waits for rows without a scroll jump', async ({ page }) => {
  await page.clock.install()
  await page.setViewportSize({ width: 1280, height: 900 })
  await page.goto('/?fixture=notes&id=notes&tailWork&singleEdit')
  const work = page.locator('[data-slot="work-block"]')
  const rows = page.locator('[data-work-id]')
  await work.evaluate((button) => (button as HTMLButtonElement).click())
  await expect(rows).toHaveCount(2)
  await expect(rows.getByRole('button', { expanded: false })).toHaveCount(2)
  await expect(
    rows.locator('[data-slot="virtualized-row-transition"][data-state]'),
  ).toHaveCount(0)
  await expect
    .poll(() =>
      page.evaluate(() => {
        const height = document.documentElement.scrollHeight
        window.scrollTo(0, height)
        return document.documentElement.scrollHeight - innerHeight - scrollY
      })
    )
    .toBeLessThanOrEqual(1)
  await expect(work).toBeInViewport({ ratio: 1 })

  const closing = rows.locator(
    '[data-slot="virtualized-row-transition"][data-state="closing"]',
  )
  const paused = await pauseWorkCollapse(work)
  expect(paused).toBe(2)
  await page.clock.runFor(300)
  await expect(closing).toHaveCount(2)

  const { removalY, settledY, distanceFromBottom } = await finishWorkCollapse(closing)
  expect(distanceFromBottom).toBeLessThanOrEqual(1)
  expect(removalY).toBeGreaterThanOrEqual(settledY - 1)
})

async function pauseWorkCollapse(work: Locator) {
  return work.evaluate(async (button) => {
    ;(button as HTMLButtonElement).click()
    await new Promise(requestAnimationFrame)
    const closing = document.querySelectorAll('[data-state="closing"]')
    return [...closing].filter((row) => {
      const animations = row.getAnimations()
      for (const animation of animations) {
        animation.pause()
        animation.currentTime = 50
      }
      return animations.length > 0
    }).length
  })
}

async function finishWorkCollapse(closing: Locator) {
  return closing.first().evaluate(async (row) => {
    const list = row.closest('[data-work-id]')!.parentElement!
    const removed = new Promise<number>((resolve) => {
      const observer = new MutationObserver(() => {
        if (list.querySelector('[data-work-id]')) return
        observer.disconnect()
        resolve(window.scrollY)
      })
      observer.observe(list, { childList: true })
    })
    for (const child of list.querySelectorAll('[data-state="closing"]')) {
      for (const animation of child.getAnimations()) animation.play()
    }
    const removalY = await removed
    await new Promise(requestAnimationFrame)
    await new Promise(requestAnimationFrame)
    return {
      removalY,
      settledY: window.scrollY,
      distanceFromBottom: document.documentElement.scrollHeight - innerHeight - scrollY,
    }
  })
}

test('searching is local and opening a result records its message link', async ({ page }) => {
  const session = '/?fixture=notes&id=notes&liveAuthors'
  await page.goto(session)
  await expect(
    page.locator('[data-row-kind="group"][data-message-id="answer"]'),
  ).toContainText('Content for answer')
  await page.keyboard.press('Control+Shift+f')
  const search = page.getByRole('dialog', { name: 'Search messages' })
  await search.getByRole('textbox').fill('answer')
  await expect(page).toHaveURL(session)
  await search.getByRole('button', { name: /Content for answer/ }).click()
  await expect(page).toHaveURL(/message=answer&messageSegment=0$/)
  await expect(search).not.toBeVisible()
  await expect(page.locator('[data-slot="message-highlight"]')).toBeVisible()
  await page.goBack()
  await expect(page).toHaveURL(session)
  await expect(search).not.toBeVisible()
  await page.goForward()
  await expect(page.locator('[data-slot="message-highlight"]')).toBeVisible()
})
