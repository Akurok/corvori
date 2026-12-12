import { expect, type Page, test } from '@playwright/test'

const original = 'She was very surprised to see him there.'
const rewrite = 'Mara froze at the sight of him.'

test.beforeEach(async ({ page }) => {
  await page.goto('/?fixture=documents-workspace&fresh')
  await expect(page.getByLabel('Document body')).toContainText('The ferry')
})

test('Enter splits paragraphs and Shift+Enter stays in the same block', async ({ page }) => {
  const body = page.getByLabel('Document body')
  const paragraphs = body.locator('p')
  await paragraphs.nth(1).click()
  await paragraphs.nth(1).selectText()
  await page.keyboard.type('One')
  await page.keyboard.press('Enter')
  const block = paragraphs.nth(2)
  await expect(block).toHaveText('')
  await page.keyboard.type('Two')
  await page.keyboard.press('Shift+Enter')
  await page.keyboard.type('Three')
  await expect(paragraphs).toHaveCount(6)
  await expect(paragraphs.nth(1)).toHaveText('One')
  await expect(paragraphs.nth(2)).toHaveText('Two\nThree', { useInnerText: true })
  await expect(block.locator('br')).toHaveCount(1)
  await expect(page.locator('body')).toHaveAttribute('data-committed', /[1-9]/)
  await page.keyboard.press('Alt+Shift+ArrowUp')
  await expect(paragraphs.nth(1)).toHaveText('Two\nThree', { useInnerText: true })
  await expect(block).toHaveText('One')
})

async function startRewrite(page: Page) {
  const body = page.getByLabel('Document body')
  await body.locator('p').nth(1).selectText()
  await page.getByRole('button', { name: 'Reword', exact: true }).click()
  const prompt = body.getByLabel('Writing instructions')
  await expect(prompt).toBeFocused()
  await prompt.fill('Show her reaction.')
  await prompt.press('Enter')
  await expect(page.locator('body')).toHaveAttribute('data-selection', original)
  await expect(body.locator('p').nth(1).getByLabel('Writing preview')).toHaveText(
    'Mara froze',
  )
  await expect(body.locator('p').nth(1)).toHaveText('Mara froze', { useInnerText: true })
  await expect(page.locator('body')).not.toHaveAttribute('data-committed')
  return body
}

test('streams a private replacement in place, compares, accepts and undoes', async ({ page }) => {
  const body = await startRewrite(page)
  const passage = body.locator('p').nth(1)
  await page.evaluate(() => window.dispatchEvent(new Event('finish-writing')))
  await expect(passage).toHaveText(rewrite, { useInnerText: true })
  await body.getByText('Show original').click()
  await expect(passage).toHaveText(original, { useInnerText: true })
  await body.getByText('Show rewrite').click()
  await body.getByRole('button', { name: 'Accept', exact: true }).click()
  await expect(passage).toHaveText(rewrite)
  await expect(page.locator('body')).toHaveAttribute('data-committed', '1')
  await page.keyboard.press('ControlOrMeta+z')
  await expect(passage).toHaveText(original)
})

test('retains selected word separators in a streamed rewrite and the accepted text', async ({ page }) => {
  const body = page.getByLabel('Document body')
  const passage = body.locator('p').nth(1)
  await passage.click()
  await passage.evaluate(el => {
    const node = el.firstChild!
    window.getSelection()!.setBaseAndExtent(node, 3, node,
      node.textContent!.indexOf('to see'))
  })
  await page.getByRole('button', { name: 'Reword', exact: true }).click()
  const prompt = body.getByLabel('Writing instructions')
  await prompt.fill('Shorten this.')
  await prompt.press('Enter')
  await expect(passage).toHaveText('She Mara froze to see him there.', {
    useInnerText: true,
  })
  await page.evaluate(() =>
    window.dispatchEvent(new CustomEvent('finish-writing', { detail: 'looked up' }))
  )
  await body.getByRole('button', { name: 'Accept', exact: true }).click()
  await expect(passage).toHaveText('She looked up to see him there.')
})

test('Escape discards the stream and ignores late output', async ({ page }) => {
  const body = await startRewrite(page)
  await page.keyboard.press('Escape')
  await expect(body.getByLabel('Writing preview')).toHaveCount(0)
  await page.evaluate(() => window.dispatchEvent(new Event('finish-writing')))
  await expect(body.locator('p').nth(1)).toHaveText(original)
  await expect(page.locator('body')).not.toHaveAttribute('data-committed')
})

test('keeps edits before a streamed rewrite through acceptance and undo', async ({ page }) => {
  const body = await startRewrite(page)
  const first = body.locator('p').first()
  await first.click()
  await page.keyboard.type('added')
  await expect(first).toContainText('added')
  await page.evaluate(() => window.dispatchEvent(new Event('finish-writing')))
  await body.getByRole('button', { name: 'Accept', exact: true }).click()
  await expect(body.locator('p').nth(1)).toHaveText(rewrite)
  await page.keyboard.press('ControlOrMeta+z')
  await expect(first).toContainText('added')
  await expect(body.locator('p').nth(1)).toHaveText(original)
})

test('moves a streaming rewrite with its source and undoes acceptance separately', async ({ page }) => {
  const body = await startRewrite(page)
  const paragraphs = body.locator('p')
  const moved = paragraphs.nth(2)
  // Keep the drop target clear of the footer so dragTo won't scroll after pointerdown.
  await moved.evaluate(el => el.scrollIntoView({ block: 'center', behavior: 'instant' }))
  await body.getByLabel('Writing preview').hover()
  const box = (await moved.boundingBox())!
  await page.getByLabel('Drag block').dragTo(moved, {
    targetPosition: { x: 10, y: box.height - 4 },
  })
  await expect(moved.getByLabel('Writing preview')).toHaveText('Mara froze')
  await expect(page.locator('body')).toHaveAttribute('data-committed', '1')
  await page.evaluate(() => window.dispatchEvent(new Event('finish-writing')))
  await body.getByRole('button', { name: 'Accept', exact: true }).click()
  await expect(moved).toHaveText(rewrite)
  await expect(body).toBeFocused()
  await page.keyboard.press('ControlOrMeta+z')
  await expect(moved).toHaveText(original)
  await page.keyboard.press('ControlOrMeta+z')
  await expect(paragraphs.nth(1)).toHaveText(original)
})

test('drops a rewrite if the writer changes the underlying text', async ({ page }) => {
  const body = await startRewrite(page)
  await page.evaluate(() => window.dispatchEvent(new Event('finish-writing')))
  await body.getByText('Show original').click()
  const passage = body.locator('p').nth(1)
  await passage.click()
  await page.keyboard.type('changed')
  await expect(body.getByRole('group', { name: 'Reword' })).toHaveCount(0)
  await expect(passage).toContainText('changed')
})

test('paces a continuation that finishes before the first frame', async ({ page }) => {
  await page.clock.install()
  const body = page.getByLabel('Document body')
  await body.locator('p').nth(1).click()
  await page.clock.pauseAt(new Date(Date.now() + 1000))
  await page.keyboard.press('ControlOrMeta+Enter')
  await expect(page.locator('body')).toHaveAttribute('data-writing-args', /continue/)
  const text = rewrite + ' She had rehearsed this moment for eleven years.'
  await page.evaluate(detail => {
    window.dispatchEvent(new CustomEvent('finish-writing', { detail }))
  }, text)
  await expect(body.getByText('Accept · Tab')).toBeVisible()
  const preview = body.getByLabel('Writing preview')
  await page.clock.runFor(200)
  const first = await preview.innerText()
  expect(first.length).toBeGreaterThan(0)
  expect(first.length).toBeLessThan(text.length)
  expect(text.startsWith(first)).toBe(true)
  await page.clock.fastForward(2000)
  await expect(preview).toHaveText(text)
  await expect(preview).toHaveAttribute('aria-busy', 'false')
  await expect(page.locator('body')).not.toHaveAttribute('data-committed')
})

test('continues at the cursor with Tab while preserving the suffix', async ({ page }) => {
  const body = page.getByLabel('Document body')
  const passage = body.locator('p').nth(1)
  await passage.click()
  await passage.evaluate(el => window.getSelection()!.collapse(el.firstChild, 4))
  await page.keyboard.press('ControlOrMeta+Enter')
  await expect(passage.getByLabel('Writing preview')).toHaveText('Mara froze')
  await page.evaluate(() => window.dispatchEvent(new Event('finish-writing')))
  await body.getByText('Accept · Tab').hover()
  await body.getByRole('group').last().screenshot({
    path: test.info().outputPath('accept.png'),
    animations: 'disabled',
  })
  await page.keyboard.press('Tab')
  await expect(passage).toHaveText('She ' + rewrite + original.slice(4))
})

test('moves a pending continuation in a blank block and accepts with no active caret', async ({ page }) => {
  const body = page.getByLabel('Document body')
  const paragraphs = body.locator('p')
  await paragraphs.nth(1).selectText()
  await page.keyboard.press('ArrowRight')
  await page.keyboard.press('Enter')
  await page.keyboard.press('ControlOrMeta+Enter')
  const preview = body.getByLabel('Writing preview')
  await expect(preview).toHaveText('Mara froze')
  await page.evaluate(() => window.dispatchEvent(new Event('finish-writing')))
  await expect(preview).toHaveText(rewrite)
  await preview.hover()
  await page.getByLabel('Drag block').dragTo(paragraphs.nth(1), {
    targetPosition: { x: 10, y: 3 },
  })
  await expect(paragraphs.nth(1).getByLabel('Writing preview')).toHaveText(rewrite)
  await body.focus()
  await page.keyboard.press('ControlOrMeta+z')
  await expect(paragraphs.nth(2).getByLabel('Writing preview')).toHaveText(rewrite)
  await page.keyboard.press('ControlOrMeta+Shift+z')
  await expect(paragraphs.nth(1).getByLabel('Writing preview')).toHaveText(rewrite)
  await page.getByLabel('Document title').focus()
  await page.keyboard.press('Tab')
  await expect(preview).toBeVisible()
  await page.evaluate(() => (document.activeElement as HTMLElement).blur())
  await page.keyboard.press('Tab')
  await expect(preview).toHaveCount(0)
  await expect(paragraphs.nth(1)).toHaveText(rewrite)
  await expect(paragraphs.nth(2)).toHaveText(original)
})

test('accepts a continuation from the review controls and preserves Shift+Tab', async ({ page }) => {
  const body = page.getByLabel('Document body')
  const passage = body.locator('p').nth(1)
  await passage.click()
  await page.keyboard.press('ControlOrMeta+Enter')
  const preview = body.getByLabel('Writing preview')
  await expect(preview).toHaveText('Mara froze')
  await page.evaluate(() => window.dispatchEvent(new Event('finish-writing')))
  await body.getByText('Accept · Tab').focus()
  await page.keyboard.press('Shift+Tab')
  await expect(preview).toBeVisible()
  await body.getByRole('button', { name: 'Try again' }).focus()
  await page.keyboard.press('Tab')
  await expect(preview).toHaveCount(0)
  await expect(passage).toContainText(rewrite)
})

test('replaces multiple paragraphs with distinct Markdown blocks', async ({ page }) => {
  const body = page.getByLabel('Document body')
  const paragraphs = body.locator('p')
  await paragraphs.nth(1).click()
  await body.evaluate(el => {
    const [, first, last] = el.querySelectorAll('p')
    window.getSelection()!.setBaseAndExtent(
      first.firstChild!,
      0,
      last.firstChild!,
      last.textContent!.length,
    )
  })
  await page.getByRole('button', { name: 'Reword', exact: true }).click()
  await body.getByLabel('Writing instructions').press('Enter')
  await expect(body.getByLabel('Writing preview')).toHaveText('Mara froze')
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('finish-writing', {
    detail: 'One.\n\nTwo.\n\nThree.',
  })))
  await body.getByRole('button', { name: 'Accept', exact: true }).click()
  await expect(paragraphs).toHaveCount(6)
  await expect(paragraphs.nth(1)).toHaveText('One.')
  await expect(paragraphs.nth(3)).toHaveText('Three.')
  await expect(page.locator('body')).toHaveAttribute('data-committed', '1')
})

test('Enter continues a checklist, Shift+Enter stays in the task and an empty item exits', async ({ page }) => {
  const body = page.getByLabel('Document body')
  const tasks = body.getByRole('checkbox')
  await body.locator('p').nth(1).selectText()
  await page.keyboard.type('[x] Pack')
  await expect(tasks.first()).toBeChecked()
  await page.keyboard.press('Enter')
  await expect(tasks).toHaveCount(2)
  await expect(tasks.last()).not.toBeChecked()
  await page.keyboard.type('Travel')
  await page.keyboard.press('Shift+Enter')
  await page.keyboard.type('by train')
  await expect(tasks).toHaveCount(2)
  await expect(body.locator('p').nth(2)).toHaveText('Travel\nby train', {
    useInnerText: true,
  })
  await page.keyboard.press('Enter')
  await expect(tasks).toHaveCount(3)
  await page.keyboard.press('Enter')
  await page.keyboard.type('Notes')
  await expect(tasks).toHaveCount(2)
  await expect(body.locator('p').nth(3)).toHaveText('Notes')
})

test('Enter starts a list item and Shift+Enter adds a line inside it', async ({ page }) => {
  const body = page.getByLabel('Document body')
  await body.locator('p').nth(1).selectText()
  await page.keyboard.type('- First')
  await page.keyboard.press('Enter')
  await page.keyboard.type('Second')
  await page.keyboard.press('Shift+Enter')
  await page.keyboard.type('detail')
  const items = body.getByRole('listitem')
  await expect(items).toHaveCount(2)
  await expect(items.last()).toHaveText('Second\ndetail', { useInnerText: true })
})

test.describe('touch editing', () => {
  test.use({ hasTouch: true, viewport: { width: 390, height: 844 } })

  test('keeps the handle beside the active paragraph without hover', async ({ page }) => {
    const paragraphs = page.getByLabel('Document body').locator('p')
    const handle = page.getByLabel('Drag block')
    await paragraphs.nth(1).tap()
    await page.keyboard.press('Enter')
    await expect(handle).toBeVisible()
    await expect.poll(async () => {
      const grip = await handle.boundingBox()
      const block = await paragraphs.nth(2).boundingBox()
      return grip && block && Math.abs(grip.y - block.y) < grip.height
    }).toBe(true)
  })
})

test('saves the caret before continuing, corrects a duplicate and reports measured usage', async ({ page }) => {
  const body = page.getByLabel('Document body')
  const passage = body.locator('p').nth(1)
  await passage.selectText()
  await page.keyboard.type('Alice Lid')
  await page.keyboard.press('ControlOrMeta+Enter')
  await expect(body.getByLabel('Writing preview')).toHaveText('Mara froze')
  const args = await page.evaluate(() => JSON.parse(document.body.dataset.writingArgs!))
  expect(args).toMatchObject({
    revision: 1,
    operation: 'continue',
    before: 'full',
    after: 'full',
    from: { offset: 10 },
    to: { offset: 10 },
  })
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('finish-writing', {
    detail: { text: 'Alice Liddel waited.', correction: true, truncated: true },
  })))
  await expect(body.getByText('Output limit reached.', { exact: false })).toBeVisible()
  await expect(body.getByText('Accept · Tab')).toHaveCount(0)
  await body.getByLabel('Correct suggestion').fill('del waited.')
  await body.getByText('Review correction').click()
  await body.getByText('Add space', { exact: true }).click()
  await expect(passage).toHaveText('Alice Lid del waited.')
  await body.getByText('Remove space', { exact: true }).click()
  await expect(passage).toHaveText('Alice Liddel waited.')
  await body.getByText('Accept · Tab').click()
  await expect(passage).toHaveText('Alice Liddel waited.')
  await page.getByLabel('Page settings').click()
  await page.getByRole('tab', { name: 'Writing' }).click()
  await page.getByText(/Last generation/).click()
  await expect(page.getByText('Reported cache reads')).toBeVisible()
  await expect(page.getByText('123', { exact: true })).toBeVisible()
  await page.getByText('Reported cache reads').scrollIntoViewIfNeeded()
  await page.getByText('Last generation', { exact: false }).locator('..').screenshot({
    path: test.info().outputPath('inspector.png'),
    animations: 'disabled',
  })
  await page.getByLabel('Add reference').click()
  await page.getByPlaceholder('Search pages…').fill('Character')
  await page.getByRole('option', { name: 'Character notes' }).click()
  await expect(page.getByLabel('Remove reference')).toBeVisible()
})

test('drops a pending continuation when its preceding text changes', async ({ page }) => {
  const body = page.getByLabel('Document body')
  const passage = body.locator('p').nth(1)
  await passage.click()
  await passage.evaluate(el => window.getSelection()!.collapse(el.firstChild, 6))
  await page.keyboard.press('ControlOrMeta+Enter')
  await expect(body.getByLabel('Writing preview')).toHaveText('Mara froze')
  await page.keyboard.press('ArrowLeft')
  await page.keyboard.type('x')
  await expect(body.getByLabel('Writing preview')).toHaveCount(0)
  await page.evaluate(() => window.dispatchEvent(new Event('finish-writing')))
  await expect(passage).not.toContainText('Mara froze')
})

test('keeps multiline continuation joined to the original paragraph and suffix', async ({ page }) => {
  const body = page.getByLabel('Document body')
  const passage = body.locator('p').nth(1)
  await passage.click()
  await passage.evaluate(el => window.getSelection()!.collapse(el.firstChild, 3))
  await page.keyboard.press('ControlOrMeta+Enter')
  await expect(body.getByLabel('Writing preview')).toHaveText('Mara froze')
  await page.evaluate(() =>
    window.dispatchEvent(
      new CustomEvent('finish-writing', { detail: ' paused.\n\nThen she' }),
    )
  )
  await body.getByText('Accept · Tab').click()
  await expect(passage).toHaveText('She paused.')
  await expect(body.locator('p').nth(2)).toHaveText('Then she' + original.slice(3))
  await expect(body).toBeFocused()
  await page.keyboard.press('ControlOrMeta+z')
  await expect(passage).toHaveText(original)
})

test('resets personal context limits to the parent defaults for this account', async ({ page }) => {
  await page.evaluate(() => {
    const limits = (before: number) => ({
      context: { before, after: 0, includeFullMessage: false },
    })
    localStorage.setItem('document-writing:owner',
      JSON.stringify({ '0': limits(8192), '3': limits(2048) }))
    localStorage.setItem('document-writing:guest', JSON.stringify({ '0': limits(4096) }))
  })
  await page.goto('/?fixture=documents-workspace&fresh')
  await page.getByLabel('Page settings').click()
  await page.getByRole('tab', { name: 'Writing' }).click()
  await page.getByText('Reset to inherited').click()
  await page.keyboard.press('Escape')
  const body = page.getByLabel('Document body')
  await body.locator('p').nth(1).click()
  await page.keyboard.press('ControlOrMeta+Enter')
  await expect(body.getByLabel('Writing preview')).toHaveText('Mara froze')
  const args = await page.evaluate(() => JSON.parse(document.body.dataset.writingArgs!))
  expect(args).toMatchObject({ before: 8192, after: 0 })
})
