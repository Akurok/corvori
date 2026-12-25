import { APP_ID } from '@cv/core/const'
import { expect, type Page, test } from '@playwright/test'

const fixture = '/?fixture=notes&id=notes&keyboardEdit&activeAgent&reword'

async function openReword(page: Page, selectionText = 'Change this.') {
  const selected = page.getByText(selectionText, { exact: true })
  await expect(page.locator('.chat-transcript-column').locator('..')).toHaveCSS('opacity',
    '1')
  await page.evaluate(() => document.fonts.ready)
  await selected.scrollIntoViewIfNeeded()
  await selected.evaluate((element) => {
    const range = document.createRange()
    range.selectNodeContents(element)
    const selection = document.getSelection()!
    selection.removeAllRanges()
    selection.addRange(range)
  })
  await selected.click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Reword Selection', exact: true }).click()
  return page.getByRole('dialog', { name: 'Reword', exact: true })
}

test('opens Reword from the selection bubble in a rendered message', async ({ page }) => {
  await page.goto(fixture)
  const target = page.getByText('Change this.', { exact: true })
  await target.evaluate(element => {
    const range = document.createRange()
    range.selectNodeContents(element)
    const selection = document.getSelection()!
    selection.removeAllRanges()
    selection.addRange(range)
  })
  await page.getByRole('button', { name: 'Reword', exact: true }).click()
  await expect(page.getByRole('dialog', { name: 'Reword' })).toBeVisible()
})

test('rewrites the selected draft and leaves the message editable and undoable', async ({ page }) => {
  await page.goto(fixture)
  await page.locator('[data-slot="chat-box"] .ProseMirror').click()
  await page.keyboard.press('ArrowUp')
  const editor = page.locator('[data-message-id="keyboard-edit"] .ProseMirror')
  await expect(editor).toBeFocused()
  await editor.getByText('Change this.', { exact: true }).selectText()
  await page.getByRole('button', { name: 'Reword', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'Reword' })
  await dialog.getByRole('button', { name: 'Reword', exact: true }).click()
  await dialog.getByRole('button', { name: 'Replace selection' }).click()
  await expect(editor).toContainText('Rewritten.')
  await expect(page.getByRole('button', { name: 'Save edit' })).toBeVisible()
  await editor.press('ControlOrMeta+z')
  await expect(editor).toContainText('Change this.')
})

async function dragContextHandle(page: Page, side: 'before' | 'after') {
  const track = await page.locator(
    `[data-slot="discrete-slider-track"][data-side="${side}"]`,
  )
    .boundingBox()
  if (!track) throw new Error('Missing context track')
  const slider = page.getByRole('slider', {
    name: side === 'before' ? 'Earlier messages' : 'Later messages',
  })
  const y = track.y + track.height / 2
  await page.mouse.move(track.x + (side === 'before' ? track.width - 2 : 2), y)
  await page.mouse.down()
  await page.mouse.move(track.x + track.width * (side === 'before' ? 0.79 : 0.21), y)
  await expect(slider).toHaveAttribute('aria-valuetext', '2k tokens')
  await page.mouse.move(track.x + track.width * (side === 'before' ? 0.72 : 0.28), y)
  await expect(slider).toHaveAttribute('aria-valuetext', '4k tokens')
  await page.mouse.up()
}

test('keeps the previous one-sided context setting as earlier messages', async ({ page }) => {
  await page.addInitScript((key) => {
    localStorage.setItem(key, JSON.stringify({
      chats: { notes: { modelId: 'fixture-first', context: 16384 } },
    }))
  }, `${APP_ID}-reword:owner`)
  await page.goto(fixture)
  const reword = await openReword(page)
  await expect(reword.getByRole('slider', { name: 'Earlier messages' }))
    .toHaveAttribute('aria-valuetext', '16k tokens')
  await expect(reword.getByRole('slider', { name: 'Later messages' }))
    .toHaveAttribute('aria-valuetext', '0 tokens')
  await expect(reword.getByRole('checkbox', { name: 'Include the full message' }))
    .not.toBeChecked()
})

test('keeps Reword in place as its contents grow', async ({ page }) => {
  const viewport = { width: 360, height: 520 }
  await page.setViewportSize(viewport)
  await page.goto(`${fixture}&longRewordPreview`)
  const reword = await openReword(page)
  const positioner = reword.locator('..')
  const prompt = reword.getByRole('textbox', { name: 'Prompt', exact: true })
  await expect(prompt).toBeFocused()
  const initial = await positioner.boundingBox()
  if (!initial) throw new Error('Missing Reword positioner')

  await prompt.fill('Make this clearer.\n'.repeat(30))
  await expect.poll(async () => (await positioner.boundingBox())?.height)
    .toBeGreaterThan(initial.height)
  expect(await positioner.boundingBox()).toMatchObject({ x: initial.x, y: initial.y })

  await reword.getByRole('button', { name: 'Reword', exact: true }).click()
  const preview = reword.getByRole('region', { name: 'Rewrite preview' })
  await expect(preview).toBeInViewport()
  const scrollY = await page.evaluate(() => window.scrollY)
  const previewScrollTop = await preview.evaluate((element) => {
    element.scrollTop = element.scrollHeight
    return element.scrollTop
  })
  expect(previewScrollTop).toBeGreaterThan(0)
  expect(await page.evaluate(() => window.scrollY)).toBe(scrollY)
  await expect(reword.getByRole('button', { name: 'Close Reword' }))
    .toBeInViewport({ ratio: 1 })
  await expect(reword.getByRole('button', { name: 'Replace selection' }))
    .toBeInViewport({ ratio: 1 })
  const copy = reword.getByRole('button', { name: 'Copy', exact: true })
  await expect(copy).toBeInViewport({ ratio: 1 })
  await copy.click()
  await expect(reword.getByRole('button', { name: 'Copied', exact: true })).toBeVisible()
  await expect(reword.getByRole('button', { name: 'Reword', exact: true }))
    .toBeInViewport({ ratio: 1 })

  const expanded = await positioner.boundingBox()
  if (!expanded) throw new Error('Missing expanded Reword positioner')
  expect(expanded).toMatchObject({ x: initial.x, y: initial.y })
  expect(expanded.y + expanded.height).toBeLessThanOrEqual(viewport.height)
})

for (const direction of ['grows', 'shrinks'] as const) {
  test(`keeps the rewritten passage in place and highlights it when the message ${direction}`, async ({ page }) => {
    await page.clock.install()
    await page.setViewportSize({ width: 720, height: 650 })
    const grows = direction === 'grows'
    const size = grows ? 'longRewordPreview' : 'shortReword'
    const selection = grows ? 'Change this.' : 'Change this. '.repeat(32).trimEnd()
    const rewrittenLine = grows ? 'Rewritten paragraph with more detail.' : 'Rewritten.'
    await page.goto(`${fixture}&${size}&scrollReword`)
    const reword = await openReword(page, selection)
    await reword.getByRole('button', { name: 'Reword', exact: true }).click()
    const preview = reword.getByRole('region', { name: 'Rewrite preview' })
    await expect(preview).toContainText(rewrittenLine)
    const highlight = page.locator('[data-slot="message-text-highlight"]')
    const before = await highlight.evaluateAll((lines) =>
      Math.min(...lines.map((line) => line.getBoundingClientRect().top))
    )
    await reword.getByRole('button', { name: 'Replace selection' }).click()
    await expect(reword).toHaveCount(0)

    const rewritten = page.locator('[data-slot="text-block"] strong')
    await expect(rewritten.first()).toHaveText(rewrittenLine)
    await expect(rewritten.last()).toHaveText(rewrittenLine)
    const firstLine = await rewritten.first().evaluate((element) => {
      const range = document.createRange()
      range.selectNodeContents(element)
      return range.getClientRects()[0].top
    })
    expect(Math.abs(firstLine - (before + 1))).toBeLessThan(3)
    await page.clock.fastForward(5000)
    if (grows) expect(await highlight.count()).toBeGreaterThan(1)
    else await expect(highlight).toHaveCount(1)
    await page.mouse.click(4, 4)
    await expect(highlight).toHaveCount(0)
  })
}

test('rewords selected text, remembers controls, and manages saved prompts', async ({ page }) => {
  await page.goto(fixture)
  let reword = await openReword(page)
  const prompt = reword.getByRole('textbox', { name: 'Prompt', exact: true })
  const earlier = reword.getByRole('slider', { name: 'Earlier messages' })
  const later = reword.getByRole('slider', { name: 'Later messages' })
  const fullMessage = reword.getByRole('checkbox', { name: 'Include the full message' })
  await expect(prompt).toBeFocused()
  const highlight = page.locator('[data-slot="message-text-highlight"]')
  await expect(highlight).toBeVisible()
  await expect(earlier).toHaveAttribute('aria-valuetext', '0 tokens')
  await expect(later).toHaveAttribute('aria-valuetext', '0 tokens')
  await expect(fullMessage).not.toBeChecked()
  await expect(reword.getByLabel('Reword model')).toContainText('First model')
  await expect(reword.getByLabel('Reword effort')).toContainText('High')

  await dragContextHandle(page, 'before')
  await expect(later).toHaveAttribute('aria-valuetext', '0 tokens')
  await dragContextHandle(page, 'after')
  await expect(earlier).toHaveAttribute('aria-valuetext', '4k tokens')

  await reword.getByLabel('Reword model').click()
  await page.getByText('Second model', { exact: true }).click()
  await reword.getByLabel('Reword effort').click()
  await page.getByRole('option', { name: 'Low', exact: true }).click()

  await earlier.press('End')
  await earlier.press('ArrowLeft')
  await expect(earlier).toHaveAttribute('aria-valuetext', '2k tokens')
  await earlier.press('Home')
  await expect(earlier).toHaveAttribute('aria-valuetext', 'Full')
  await fullMessage.click()
  await expect(fullMessage).toBeChecked()
  await expect(earlier).toHaveAttribute('aria-valuetext', 'Full')
  await expect(later).toHaveAttribute('aria-valuetext', '4k tokens')
  await prompt.fill('Make it clearer.')
  await page.mouse.click(4, 4)
  await expect(reword).toBeVisible()
  await reword.getByRole('button', { name: 'Close Reword' }).click()
  await expect(reword).toHaveCount(0)
  await expect(highlight).toHaveCount(0)

  await page.reload()
  reword = await openReword(page)
  await expect(earlier).toHaveAttribute('aria-valuetext', 'Full')
  await expect(later).toHaveAttribute('aria-valuetext', '4k tokens')
  await expect(fullMessage).toBeChecked()
  await expect(reword.getByLabel('Reword model')).toContainText('Second model')
  await expect(reword.getByLabel('Reword effort')).toContainText('Low')
  await reword.getByRole('button', { name: 'Prompts' }).click()
  const picker = page.getByRole('dialog', { name: 'Reword prompts' })
  await picker.getByRole('button', { name: 'Save prompt: Make it clearer.' }).click()
  const save = page.getByRole('dialog', { name: 'Save prompt' })
  await save.getByRole('textbox', { name: 'Prompt title' }).fill('Clarity')
  await save.getByRole('button', { name: 'Save', exact: true }).click()
  const savedPrompt = picker.getByRole('button', { name: 'Clarity', exact: true })
  await expect(savedPrompt).toBeVisible()
  await picker.getByRole('tab', { name: 'Recent' }).click()
  await picker.getByRole('button', { name: 'Clear recents' }).click()
  await expect(picker.getByText('No recent prompts')).toBeVisible()
  await picker.getByRole('tab', { name: 'Saved' }).click()
  await savedPrompt.click()
  await expect(prompt).toHaveValue('Make it clearer.')

  await reword.getByRole('button', { name: 'Prompts' }).click()
  await picker.getByRole('tab', { name: 'Saved' }).click()
  const deletePrompt = picker.getByRole('button', { name: 'Delete prompt: Clarity' })
  const confirm = page.getByRole('alertdialog', { name: 'Delete prompt?' })
  await deletePrompt.click()
  await confirm.getByRole('button', { name: 'Cancel' }).click()
  await expect(deletePrompt).toBeVisible()
  await deletePrompt.click()
  await confirm.getByRole('button', { name: 'Delete', exact: true }).click()
  await expect(picker.getByText('No saved prompts')).toBeVisible()
  await reword.getByRole('button', { name: 'Prompts' }).click()
  await expect(prompt).toHaveValue('Make it clearer.')

  await reword.getByRole('button', { name: 'Reword', exact: true }).click()
  await expect(reword.getByText('Rewritten.')).toBeVisible()
  const submittedContext = await page.locator('body').getAttribute('data-reword-context')
  expect(JSON.parse(submittedContext ?? 'null')).toEqual({
    before: 'full',
    after: 4096,
    includeFullMessage: true,
  })
  await reword.getByRole('button', { name: 'Replace selection' }).click()
  await expect(reword).toHaveCount(0)
  await expect(highlight).toBeVisible()
  const message = page.locator('[data-slot="text-block"]').filter({
    hasText: 'Keep this too.',
  })
  await expect(message).toHaveText('Keep this. Rewritten. Keep this too.')
  await expect(message.locator('strong')).toHaveText('Rewritten.')
})
