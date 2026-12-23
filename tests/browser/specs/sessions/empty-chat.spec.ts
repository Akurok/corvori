import { APP_ID } from '@cv/core/const'
import { expect, type Page, test } from '@playwright/test'

test('only guards reload while the composer has draft content', async ({ page }) => {
  await page.goto('/?fixture=empty-chat')
  const composer = page.locator('[data-slot="chat-box"]')
  const editor = composer.locator('[contenteditable="true"]')
  const attemptsUnload = () =>
    page.evaluate(() => {
      const event = new Event('beforeunload', { cancelable: true })
      return !window.dispatchEvent(event)
    })

  await editor.click()
  expect(await attemptsUnload()).toBe(false)
  await editor.fill('   ')
  expect(await attemptsUnload()).toBe(false)

  await editor.fill('Draft message')
  await editor.blur()
  await expect.poll(attemptsUnload).toBe(true)
  await editor.fill('')
  await expect.poll(attemptsUnload).toBe(false)

  await page.locator('input[name="attachment"]').setInputFiles({
    name: 'draft.txt',
    mimeType: 'text/plain',
    buffer: Buffer.from('Draft attachment'),
  })
  await expect.poll(attemptsUnload).toBe(true)
  await composer.getByRole('button', { name: 'Remove file draft.txt' }).click()
  await expect.poll(attemptsUnload).toBe(false)
})

async function expectWelcomeForAgent(page: Page, agentNumber: number) {
  const welcome = page.getByRole('region', { name: 'Welcome' })
  await expect(
    welcome.getByText(new RegExp(`\\bAgent ${agentNumber}\\b`)),
  ).toBeVisible()
}

test('shows the unrestricted-access toggle before creating a chat without a workspace', async ({ page }) => {
  await page.goto('/?fixture=empty-chat')
  const ask = page.getByRole('button', { name: /allow unrestricted access/ })
  const unrestricted = page.getByRole('button', { name: /require approvals/ })
  await ask.evaluate((button) => {
    const observer = new MutationObserver(() => {
      const ripple = button.querySelector(':scope > span')
      if (!ripple) return
      observer.disconnect()
      const { transform } = getComputedStyle(ripple)
      const scale = new DOMMatrixReadOnly(transform).a
      button.setAttribute('data-ripple-start-scale', String(scale))
    })
    observer.observe(button, { childList: true })
  })

  await ask.click()
  await expect(unrestricted).toHaveAttribute('aria-pressed', 'true')
  const scale = await unrestricted.getAttribute('data-ripple-start-scale')
  expect(Number.parseFloat(scale ?? '')).toBeLessThan(1)
  await unrestricted.click()
  await expect(ask).toHaveAttribute('aria-pressed', 'false')
})

test('provider setup overrides prompts and selection, and updates after setup', async ({ page }) => {
  await page.goto('/?fixture=empty-chat&noProviders&prompts')
  await expect(
    page.getByRole('heading', { name: 'Connect a model provider' }),
  ).toBeVisible()
  await expect(
    page.getByRole('button', { name: 'Choose another agent' }),
  ).toHaveCount(0)
  await expect(
    page.getByText('I am your configured welcome prompt.'),
  ).toHaveCount(0)
  await page.getByRole('button', { name: 'Open models settings' }).click()
  expect(new URL(page.url()).searchParams.get('view')).toBe('settings:models')
  await page.evaluate(() => window.dispatchEvent(new Event('add-provider')))
  await expect(
    page.getByText('I am your configured welcome prompt.'),
  ).toBeVisible()
  await expect(
    page.getByRole('button', { name: 'Choose another agent' }),
  ).toBeVisible()
})

test('agent grid loads four, expands, and searches beyond loaded names and descriptions', async ({ page }) => {
  await page.goto('/?fixture=empty-chat&noAgent')
  const grid = page.getByRole('region', { name: 'Choose an agent' })
  await expect(grid.getByRole('button', { name: /^Agent \d/ })).toHaveCount(4)
  await expect(grid.getByRole('button', { name: /^Agent 0 / })).toContainText(
    'No description provided',
  )
  await grid.getByRole('button', { name: 'View all agents' }).click()
  await expect(grid.getByRole('button', { name: /^Agent \d/ })).toHaveCount(16)
  await grid.getByRole('button', { name: 'Load more agents' }).click()
  await expect(grid.getByRole('button', { name: /^Agent \d/ })).toHaveCount(28)
  await page
    .getByRole('textbox', { name: 'Search agents' })
    .fill('DOCUMENTATION')
  await expect(grid.getByRole('button', { name: /^Agent 29/ })).toBeVisible()
  await expect(grid.getByRole('button', { name: /^Agent \d/ })).toHaveCount(1)
  await grid.getByRole('button', { name: /^Agent 29/ }).click()
  await expectWelcomeForAgent(page, 29)
  await page.getByRole('button', { name: 'Choose another agent' }).click()
  await expect(grid.getByRole('button', { name: /^Agent \d/ })).toHaveCount(4)
  await expect(
    grid.getByRole('button', { name: /^Agent \d/ }).first(),
  ).toContainText('Agent 29')
})

test('agent pagination keeps cards unclipped and the list still while loading', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 2400 })
  await page.goto('/?fixture=empty-chat&noAgent&deferAgentPages')
  const grid = page.getByRole('region', { name: 'Choose an agent' })
  const cards = grid.getByRole('button', { name: /^Agent \d/ })
  const firstCard = cards.first()
  await expect(cards).toHaveCount(4)
  const chromeHeight = () =>
    firstCard.evaluate((button) => {
      const section = button.closest('section')!
      const cardGrid = button.closest('.grid')!
      return (
        section.getBoundingClientRect().height
        - cardGrid.getBoundingClientRect().height
      )
    })
  const fixedHeight = await chromeHeight()

  for (const count of [16, 28, 30]) {
    const action = grid.getByRole('button', {
      name: count === 16 ? 'View all agents' : 'Load more agents',
    })
    await action.click({ trial: true })
    const heading = grid.getByRole('heading')
    const headingBefore = (await heading.boundingBox())!
    const before = (await firstCard.boundingBox())!
    await action.click()
    await expect(
      grid.getByRole('button', { name: 'Loading agents…' }),
    ).toBeDisabled()
    const during = (await firstCard.boundingBox())!
    expect(Math.abs(during.y - before.y)).toBeLessThan(1)
    const unclipped = await page.evaluate(
      (count) =>
        new Promise<boolean>((resolve) => {
          function sample() {
            const buttons = document.querySelectorAll<HTMLButtonElement>(
              'section[aria-label="Choose an agent"] .grid button',
            )
            const card = buttons[count - 1]
            if (card) {
              const bounds = card.getBoundingClientRect()
              if (Math.abs(bounds.height - card.offsetHeight) > 1) {
                resolve(false)
                return
              }
              for (
                let parent = card.parentElement;
                parent;
                parent = parent.parentElement
              ) {
                if (getComputedStyle(parent).overflowY === 'visible') continue
                const clip = parent.getBoundingClientRect()
                if (
                  bounds.top < clip.top - 1
                  || bounds.bottom > clip.bottom + 1
                ) {
                  resolve(false)
                  return
                }
              }
              const style = getComputedStyle(card.parentElement!)
              const offset = new DOMMatrixReadOnly(style.transform).m42
              if (style.opacity === '1' && offset === 0) {
                resolve(true)
                return
              }
            }
            requestAnimationFrame(sample)
          }
          window.dispatchEvent(new Event('load-agent-page'))
          requestAnimationFrame(sample)
        }),
      count,
    )
    expect(unclipped).toBe(true)
    await expect(cards).toHaveCount(count)
    await expect(grid.locator('[aria-busy]')).toHaveAttribute(
      'aria-busy',
      'false',
    )
    await expect.poll(chromeHeight).toBeCloseTo(fixedHeight, 0)
    const headingAfter = (await heading.boundingBox())!
    expect(Math.abs(headingAfter.y - headingBefore.y)).toBeLessThan(1)
  }
  await expect(
    grid.getByRole('button', { name: 'Load more agents' }),
  ).toHaveCount(0)
})

test('clipped descriptions stay inside cards and open independently of agent selection', async ({ page }) => {
  await page.goto('/?fixture=empty-chat&noAgent&longDescriptions')
  const card = page.getByRole('button', { name: /^Agent 1 / })
  await page.getByRole('button', { name: /^Agent 0 / }).hover()
  await expect(page.getByRole('tooltip')).toHaveCount(0)
  for (const width of [1280, 320]) {
    await page.setViewportSize({ width, height: 720 })
    await expect
      .poll(() =>
        card.getByText(/^A VERY/).evaluate((text) => {
          const button = text.closest('button')!
          const bounds = text.getBoundingClientRect()
          const cardBounds = button.getBoundingClientRect()
          return (
            text.scrollHeight > text.clientHeight
            && bounds.bottom < cardBounds.bottom
            && bounds.right < cardBounds.right
          )
        })
      )
      .toBe(true)
    // A viewport resize can leave the pointer on the same card after Escape.
    await page
      .getByRole('heading', { name: 'Who would you like to work with?' })
      .hover()
    await card.hover()
    const popover = page.getByRole('tooltip')
    await expect(popover).toBeVisible()
    await expect(popover).toContainText('Description ends here.')
    const bounds = (await popover.boundingBox())!
    expect(bounds.x).toBeGreaterThanOrEqual(0)
    expect(bounds.x + bounds.width).toBeLessThanOrEqual(width)
    await page.keyboard.press('Escape')
    await expect(popover).toBeHidden()
    await expect(card).toBeEnabled()
  }
  await card.click()
  await expectWelcomeForAgent(page, 1)
})

test('holding an agent card reveals its description without selecting it on release', async ({ browser, baseURL }) => {
  const context = await browser.newContext({
    baseURL,
    hasTouch: true,
    viewport: { width: 320, height: 720 },
  })
  try {
    const page = await context.newPage()
    await page.goto('/?fixture=empty-chat&noAgent&longDescriptions')
    const card = page.getByRole('button', { name: /^Agent 1 / })
    await card.scrollIntoViewIfNeeded()
    await card.dispatchEvent('pointerdown', {
      pointerType: 'touch',
      pointerId: 1,
      button: 0,
    })
    await expect(page.getByRole('tooltip')).toContainText(
      'Description ends here.',
    )
    await card.dispatchEvent('pointerup', {
      pointerType: 'touch',
      pointerId: 1,
    })
    await card.dispatchEvent('click')
    await expect(
      page.getByRole('region', { name: 'Choose an agent' }),
    ).toBeVisible()
    await expect(page.getByRole('tooltip')).toBeVisible()
    await page.keyboard.press('Escape')
    await card.tap()
    await expectWelcomeForAgent(page, 1)
  } finally {
    await context.close()
  }
})

test('starters fill the composer, disable during drafting, and switching preserves the draft', async ({ page }) => {
  await page.goto('/?fixture=empty-chat')
  const editor = page.locator('[contenteditable="true"]').first()
  await page.getByRole('button', { name: 'Improve a draft' }).click()
  await expect(editor).toHaveText('Help me improve this draft:')
  await expect(
    page.getByRole('button', { name: 'Improve a draft' }),
  ).toBeDisabled()
  await expect(
    page.getByRole('heading', { name: 'What’s on your mind?' }),
  ).toBeVisible()
  expect(new URL(page.url()).searchParams.has('id')).toBe(false)
  await page.getByRole('button', { name: 'Choose another agent' }).click()
  await expect(
    page.getByRole('textbox', { name: 'Search agents' }),
  ).toBeVisible()
  await expect(editor).toHaveText('Help me improve this draft:')
  await page.getByRole('button', { name: /^Agent 1 / }).click()
  await expectWelcomeForAgent(page, 1)
  await expect(
    page.getByRole('button', { name: 'Improve a draft' }),
  ).toBeDisabled()
  await editor.press('ControlOrMeta+A')
  await editor.press('Backspace')
  await expect(
    page.getByRole('button', { name: 'Improve a draft' }),
  ).toBeEnabled()
  await editor.fill('   ')
  await expect(
    page.getByRole('button', { name: 'Improve a draft' }),
  ).toBeEnabled()
})

test('agent selection prevents a second choice until it completes', async ({ page }) => {
  await page.goto('/?fixture=empty-chat&noAgent&deferSelection')
  const card = page.getByRole('button', { name: /^Agent 3 / })
  const otherCard = page.getByRole('button', { name: /^Agent 0 / })
  await card.click()

  await expect(card).toBeDisabled()
  await expect(otherCard).toBeDisabled()
  await page.evaluate(() => window.dispatchEvent(new Event('complete-selection')))
  await expectWelcomeForAgent(page, 3)
  await expect(card).toHaveCount(0)
})

test('failed agent selection re-enables the cards', async ({ page }) => {
  await page.goto('/?fixture=empty-chat&noAgent&failSelection')
  const card = page.getByRole('button', { name: /^Agent 3 / })
  await card.click()
  await expect(card).toBeEnabled()
  await expect(page.getByRole('button', { name: /^Agent 0/ })).toBeEnabled()
})

test('project suggestions require a source and reading capability', async ({ page }) => {
  await page.goto('/?fixture=empty-chat&folder=workspace')
  await expect(
    page.getByRole('button', { name: 'Explore the project' }),
  ).toBeVisible()
  await page.getByRole('button', { name: 'Plan a change' }).click()
  await expect(
    page.getByRole('button', { name: 'Disable plan mode' }),
  ).toBeVisible()
  await expect(page.locator('[contenteditable="true"]').first()).toHaveText(
    'Help me plan this change:',
  )
  await page.goto('/?fixture=empty-chat&folder=workspace&organizationOnly')
  await expect(
    page.getByRole('button', { name: 'Work with a file' }),
  ).toBeVisible()
  await expect(
    page.getByRole('button', { name: 'Explore the project' }),
  ).toHaveCount(0)
  await page.goto('/?fixture=empty-chat&folder=workspace&noReadTools')
  await expect(
    page.getByRole('button', { name: 'Work with a file' }),
  ).toBeVisible()
})

test('restored drafts disable task cards and delayed settings do not flash setup', async ({ page }) => {
  await page.addInitScript(
    (key) =>
      localStorage.setItem(
        key,
        JSON.stringify({
          '@new-chat': {
            document: {
              type: 'doc',
              content: [{
                type: 'paragraph',
                content: [{ type: 'text', text: 'Recovered draft' }],
              }],
            },
            updatedAt: Date.now(),
          },
        }),
      ),
    `${APP_ID}-composer-drafts:owner`,
  )
  await page.goto('/?fixture=empty-chat&slowWelcome')
  await expect(page.locator('[contenteditable="true"]').first()).toHaveText(
    'Recovered draft',
  )
  await expect(
    page.getByRole('heading', { name: 'Connect a model provider' }),
  ).toHaveCount(0)
  await page.evaluate(() => window.dispatchEvent(new Event('resolve-welcome')))
  await expect(
    page.getByRole('heading', { name: 'What’s on your mind?' }),
  ).toBeVisible()
  await expect(
    page.getByRole('button', { name: 'Improve a draft' }),
  ).toBeDisabled()
})

test('file starter appends attachments in selection order and disables task cards', async ({ page }) => {
  await page.goto('/?fixture=empty-chat')
  const chooser = page.waitForEvent('filechooser')
  await page.getByRole('button', { name: 'Work with a file' }).click()
  const textFile = (name: string) => ({
    name,
    mimeType: 'text/plain',
    buffer: Buffer.from(name),
  })
  await (await chooser).setFiles([textFile('notes.txt'), textFile('plan.txt')])
  const files = page.getByText(/^(notes|plan|draft)\.txt$/)
  await expect(files).toHaveText(['notes.txt', 'plan.txt'])
  await expect(
    page.getByRole('button', { name: 'Work with a file' }),
  ).toBeDisabled()
  await expect(page.locator('[contenteditable="true"]').first()).toBeFocused()
  await page
    .locator('input[type="file"][name="attachment"]')
    .setInputFiles(textFile('draft.txt'))
  await expect(files).toHaveText(['notes.txt', 'plan.txt', 'draft.txt'])
})

test('creates an empty session with the selected settings and carries its unsent draft', async ({ page }) => {
  await page.goto(
    '/?fixture=empty-chat&createSession&folder=workspace&failCreate',
  )
  const editor = page.locator('[data-slot="editor"]')
  await page.getByRole('button', { name: 'Plan a change' }).click()
  await page.getByRole('button', { name: /allow unrestricted access/ }).click()
  await editor.fill('Keep this as a draft')
  await page.locator('input[type="file"][name="attachment"]').setInputFiles({
    name: 'notes.txt',
    mimeType: 'text/plain',
    buffer: Buffer.from('Local attachment'),
  })
  const create = page.getByRole('button', {
    name: 'Create session',
    exact: true,
  })
  await expect(page.getByText('notes.txt', { exact: true })).toBeVisible()
  await create.click()
  await expect(create).toBeEnabled()
  await expect(editor).toHaveText('Keep this as a draft')
  await expect(page.getByText('notes.txt', { exact: true })).toBeVisible()
  await create.click()
  await expect(page).toHaveURL(/\?id=created-session$/)
  await expect(page.getByLabel('Opening message')).toHaveText('None')
  await expect(editor).toHaveText('Keep this as a draft')
  await expect(page.getByText('notes.txt', { exact: true })).toBeVisible()
  const calls = JSON.parse(
    await page.getByLabel('Session create calls').innerText(),
  )
  expect(calls).toHaveLength(2)
  expect(calls[1].args).toMatchObject({
    folderId: 'workspace',
    activeAgentId: 'agent-0',
    mode: 'plan',
    approvalMode: 'unrestricted',
  })

  await page.goBack()
  await expect(page).toHaveURL(/folder=workspace&failCreate$/)
  await expect(editor).toHaveText('')
  await editor.fill('Separate new-session draft')
  await page.goForward()
  await expect(editor).toHaveText('Keep this as a draft')
  await page.goBack()
  await expect(editor).toHaveText('Separate new-session draft')
})

test('carries plan mode into the first turn of a standalone chat', async ({ page }) => {
  await page.goto('/?fixture=empty-chat&createSession')
  const planIndicator = page.getByRole('button', { name: 'Disable plan mode' })
  await page.getByRole('button', { name: 'Make a plan' }).click()
  await expect(planIndicator).toBeVisible()
  const editor = page.locator('[data-slot="editor"]')
  await editor.fill('Help me plan a garden.')
  await editor.press('Enter')

  await expect(page.getByLabel('Opening message')).toHaveText('Help me plan a garden.')
  const calls = JSON.parse(await page.getByLabel('Session create calls').innerText())
  expect(calls).toHaveLength(1)
  expect(calls[0].args).toMatchObject({ mode: 'plan' })
  expect(calls[0].args).not.toHaveProperty('folderId')
})

test('confirms attachment embedding before creating a session and hands off the choice', async ({ page }) => {
  await page.goto('/?fixture=empty-chat&createSession&folder=workspace')
  const editor = page.locator('[data-slot="editor"]')
  await editor.fill('Send this now')
  await page.locator('input[name="attachment"]').setInputFiles({
    name: 'notes.txt',
    mimeType: 'text/plain',
    buffer: Buffer.from('notes'),
  })
  await expect(page.getByRole('button', { name: 'Preview notes.txt' })).toBeVisible()
  await editor.press('Enter')
  const dialog = page.getByRole('alertdialog', { name: 'Embed attachments?' })
  await expect(dialog).toBeVisible()
  await expect(page).toHaveURL(/folder=workspace$/)
  await expect(editor).toHaveText('Send this now')
  await dialog.getByRole('button', { name: 'Embed', exact: true }).click()
  await expect(page).toHaveURL(/\?id=created-session$/)
  await expect(page.getByLabel('Opening message')).toHaveText('Send this now')
  await expect(page.getByLabel('Embedded attachment count')).toHaveText('1')

  await page.goBack()
  await expect(page).toHaveURL(/folder=workspace$/)
  await expect(editor).toHaveText('')
  await page.goForward()
  await expect(page.getByLabel('First-message handoffs')).toHaveText('1')
  await expect(page.getByLabel('Opening message')).toHaveText('Send this now')
})

test('keeps attachments local when creating a session with no agent', async ({ page }) => {
  await page.goto('/?fixture=empty-chat&createSession&noAgent')
  const editor = page.locator('[data-slot="editor"]')
  await editor.fill('Send this locally')
  await page.locator('input[name="attachment"]').setInputFiles({
    name: 'notes.txt',
    mimeType: 'text/plain',
    buffer: Buffer.from('notes'),
  })
  await expect(page.getByRole('button', { name: 'Preview notes.txt' })).toBeVisible()
  await editor.press('Enter')
  await expect(page.getByLabel('Opening message')).toHaveText('Send this locally')
  await expect(page.getByLabel('Embedded attachment count')).toHaveText('0')
  await expect(page.getByRole('alertdialog', { name: 'Embed attachments?' })).toBeHidden()
})

test('accepts a user shell command as the first message without a workspace', async ({ page }) => {
  await page.goto('/?fixture=empty-chat&createSession')
  const editor = page.locator('[data-slot="editor"]')
  await editor.fill('$ pwd')
  await editor.press('Enter')
  await expect(page).toHaveURL(/\?id=created-session$/)
  await expect(page.getByLabel('Opening message')).toHaveText('$ pwd')
})

test('a later session visit wins over an in-flight first message', async ({ page }) => {
  await page.goto(
    '/?fixture=empty-chat&createSession&folder=workspace&deferCreate',
  )
  const editor = page.locator('[data-slot="editor"]')
  await editor.fill('Preserve my draft')
  await editor.press('Enter')
  await page.getByRole('link', { name: 'Other session' }).click()
  await expect(page).toHaveURL(/id=other-session$/)
  await page.getByRole('button', { name: 'Complete creation' }).click()
  await expect(page.getByLabel('First-message handoffs')).toHaveText('0')
  await page.goBack()
  await expect(editor).toHaveText('Preserve my draft')
})

test('previews the returning profile and resets edits when the invite changes', async ({ page }) => {
  await page.goto('/?fixture=empty-chat&joinSession')
  await page.getByRole('button', { name: 'Join session' }).click()
  const dialog = page.getByRole('dialog')
  const token = dialog.getByRole('textbox', { name: 'Invite token' })
  const name = dialog.getByRole('textbox', { name: 'Name' })
  await token.fill('returning')
  await expect(name).toHaveValue('Last session name')
  const reset = dialog.getByRole('button', { name: 'Reset to profile avatar' })
  const remove = dialog.getByRole('button', { name: 'Remove avatar' })
  await dialog.locator('input[type="file"]').setInputFiles({
    name: 'avatar.svg',
    mimeType: 'image/svg+xml',
    buffer: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'),
  })
  await expect(
    dialog.getByRole('button', { name: 'Cancel avatar change' }),
  ).toBeVisible()
  await reset.click()
  await expect(reset).toHaveCount(0)
  await expect(
    dialog.getByRole('button', { name: 'Choose avatar' }).locator('img'),
  ).toHaveAttribute('src', /account-avatar\.svg$/)
  await remove.click()
  await expect(reset).toBeVisible()
  await name.fill('Unsaved')
  await token.fill('wrong')
  await expect(dialog.getByRole('alert')).toContainText('invalid')
  await expect(
    dialog.getByRole('button', { name: 'Join', exact: true }),
  ).toBeDisabled()
  await token.fill('invite')
  await expect(name).toHaveValue('Account name')
  await expect(name).toHaveAttribute('placeholder', 'Anonymous')
  await token.fill('member')
  await expect(name).toHaveCount(0)
  await dialog.getByRole('button', { name: 'Open session' }).click()
  await expect(page).toHaveURL(/\?id=shared-session$/)
})

test('keeps the selected join avatar after a lost response and retries on demand', async ({ page }) => {
  let submits = 0
  const cors = {
    'access-control-allow-origin': 'http://127.0.0.1:4178',
    'access-control-allow-credentials': 'true',
    'access-control-allow-methods': 'GET, POST, OPTIONS',
    'access-control-allow-headers': 'authorization, content-type',
  }
  await page.route('**/api/auth/convex/token',
    (route) => route.fulfill({ headers: cors, json: { token: 'fixture-token' } }))
  await page.route('**/io/avatar/upload', async (route) => {
    if (route.request().method() === 'OPTIONS') {
      await route.fulfill({ status: 204, headers: cors })
    } else if (++submits === 1) {
      await route.abort('connectionreset')
    } else {
      await route.fulfill({
        headers: cors,
        json: { sessionId: 'shared-session' },
      })
    }
  })

  await page.goto('/?fixture=empty-chat&joinSession')
  await page.getByRole('button', { name: 'Join session' }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByRole('textbox', { name: 'Invite token' }).fill('invite')
  const name = dialog.getByRole('textbox', { name: 'Name' })
  await name.fill('Alex')
  await dialog.locator('input[type="file"]').setInputFiles({
    name: 'avatar.png',
    mimeType: 'image/png',
    buffer: Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==',
      'base64',
    ),
  })
  await expect(
    dialog.getByRole('button', { name: 'Cancel avatar change' }),
  ).toBeVisible()
  expect(submits).toBe(0)

  const join = dialog.getByRole('button', { name: 'Join', exact: true })
  await join.click()
  await expect(dialog.getByRole('alert')).toContainText(
    'Could not confirm whether you joined',
  )
  await expect(name).toHaveValue('Alex')
  await expect(
    dialog.getByRole('button', { name: 'Cancel avatar change' }),
  ).toBeVisible()
  await join.click()
  await expect(page).toHaveURL(/\?id=shared-session$/)
  expect(submits).toBe(2)
})

test('empty and unmatched agent libraries offer useful next steps', async ({ page }) => {
  await page.goto('/?fixture=empty-chat&noAgent')
  await page.getByRole('textbox', { name: 'Search agents' }).fill('nonexistent')
  await expect(page.getByText('No agents match your search.')).toBeVisible()
  await page.goto('/?fixture=empty-chat&noAgent&emptyAgents')
  await page.getByRole('button', { name: 'Create an agent' }).click()
  expect(new URL(page.url()).searchParams.get('view')).toBe('agent:profile')
})

test('welcome and expanded agent cards fit narrow and short viewports', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 })
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.goto('/?fixture=empty-chat&noAgent&longNames')
  await page.getByRole('button', { name: 'View all agents' }).click()
  const longCard = page.getByRole('button', { name: /^VeryLongAgentName/ })
  const cardSizes = await page
    .getByRole('region', { name: 'Choose an agent' })
    .getByRole('button', { name: /^(Agent \d|VeryLongAgentName)/ })
    .evaluateAll((cards) =>
      cards.map((card) => {
        const { width, height } = card.getBoundingClientRect()
        return { width, height }
      })
    )
  expect(cardSizes.length).toBeGreaterThan(4)
  for (const size of cardSizes) {
    expect(size).toEqual(cardSizes[0]!)
  }
  await longCard.scrollIntoViewIfNeeded()
  await expect(longCard).toBeInViewport()
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true)
  await longCard.click()
  await expect(
    page.getByRole('button', { name: 'Choose another agent' }),
  ).toBeVisible()
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true)
})

test('short mobile welcome keeps its content within the scrollable area', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 })
  await page.goto('/?fixture=empty-chat')
  const chooseAgent = page.getByRole('button', { name: 'Choose another agent' })
  const lastStarter = page.getByRole('button', { name: 'Make a plan' })
  await expect(chooseAgent).toBeVisible()
  const scroller = page.locator('[data-slot="chat-layout"] .overflow-y-auto').first()
  expect((await scroller.boundingBox())!.y).toBeGreaterThanOrEqual(72)

  const initialTop = (await chooseAgent.boundingBox())!.y
  await scroller.evaluate((element, offset) => {
    element.scrollTop += offset
  }, initialTop - 30)
  await chooseAgent.scrollIntoViewIfNeeded()
  const top = await chooseAgent.boundingBox()
  expect(top!.y).toBeGreaterThanOrEqual(72)

  await lastStarter.scrollIntoViewIfNeeded()
  await expect(lastStarter).toBeInViewport()
})
