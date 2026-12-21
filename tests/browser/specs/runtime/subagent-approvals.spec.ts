import { expect, type Page, test } from '@playwright/test'

const picker = (page: Page) => page.locator('[data-slot="tool-approval-picker"]')
const note = (page: Page) => picker(page).locator('[contenteditable="true"]')
const composer = (page: Page) =>
  page.locator('[data-slot="chat-box"] [contenteditable="true"]')
const review = (page: Page) =>
  page.getByRole('button', { name: 'Review approval', exact: true })
const actions = (page: Page) =>
  picker(page).getByRole('group', { name: 'Approval actions' })
const moreOptions = (page: Page) =>
  picker(page).getByRole('button', { name: 'More approval options' })
const permissionsMenu = (page: Page) =>
  page.getByRole('dialog', { name: 'Permissions', exact: true })
const curlPermission = (page: Page) =>
  permissionsMenu(page).getByRole('button', { name: 'Run curl outside the sandbox' })

async function releaseApprovals(page: Page) {
  await page.evaluate(() => window.dispatchEvent(new Event('release-approvals')))
}

async function mutations(page: Page) {
  const calls = JSON.parse(
    (await page.getByTestId('approval-mutations').textContent()) ?? '[]',
  ) as {
    name: string
    args: Record<string, unknown>
  }[]
  return calls.filter(({ name }) => !name.startsWith('typing:'))
}

async function resolveApproval(page: Page) {
  await page
    .getByRole('button', { name: 'Resolve approval', exact: true })
    .click()
}

test('updates unrestricted access in an existing chat without a workspace', async ({ page }) => {
  await page.goto('/?fixture=subagent-approvals&id=parent&delayedApprovals')
  const ask = page.getByRole('button', { name: /allow unrestricted access/ })
  const unrestricted = page.getByRole('button', { name: /require approvals/ })
  await ask.click()
  await expect(unrestricted).toHaveAttribute('aria-pressed', 'true')
  await unrestricted.click()
  await expect(ask).toHaveAttribute('aria-pressed', 'false')
  expect(await mutations(page)).toEqual([
    {
      name: 'sessions:setApprovalMode',
      args: { sessionId: 'parent', mode: 'unrestricted' },
    },
    {
      name: 'sessions:setApprovalMode',
      args: { sessionId: 'parent', mode: 'ask' },
    },
  ])

  await page.goto('/?fixture=subagent-approvals&id=parent&nonAdmin')
  await expect(ask).toHaveCount(0)
})

test('launches expand by keyboard and link to the named child', async ({ page }) => {
  await page.goto('/?fixture=subagent-approvals&id=parent&launches&delayedApprovals')
  const launches = page.getByRole('button', { name: 'Launched 2 sub-agents' })
  const single = page.getByRole('button', { name: 'Launched 1 sub-agent' })
  await expect(launches).toHaveAttribute('aria-expanded', 'false')
  await expect(single).toHaveAttribute('aria-expanded', 'false')
  await single.click()
  await page.getByRole('button', { name: /Review errors.*failed/i }).click()
  await expect(page.getByText('Agent unavailable')).toBeVisible()
  await single.click()
  await launches.press('Enter')
  await expect(launches).toHaveAttribute('aria-expanded', 'true')
  const second = page.getByRole('button', { name: 'Launched: Explore task (2)' })
  await expect(second).toContainText('Approval')
  await expect(second).toContainText('tokens')
  await second.click()
  await expect(page).toHaveURL(/id=sibling/)
  await expect(page.locator('[data-slot="subagent-banner"]')).toContainText('Explore task (2)')
  await page.getByRole('button', { name: 'Back to parent' }).click()
  await expect(launches).toHaveAttribute('aria-expanded', 'true')
  await page.getByRole('button', { name: /Report from Explore task/i }).click()
  await expect(page).toHaveURL(/id=child/)
})

test('steers from the child composer without clearing its approval', async ({ page }) => {
  await page.goto('/?fixture=subagent-approvals&id=child')
  await picker(page).getByRole('button', { name: 'Hide', exact: true }).click()
  await composer(page).fill('Check the handler')
  await page.getByRole('button', { name: 'Send', exact: true }).click()
  await expect(composer(page)).toHaveText('')
  expect(await mutations(page)).toMatchObject([{
    name: 'chat:sendMessage',
    args: { sessionId: 'child', content: 'Check the handler' },
  }])
  await review(page).click()
  await expect(picker(page)).toContainText('git push origin first')
})

test('approves locally with a note and keeps the parent queue synchronized', async ({ page }) => {
  await page.goto('/?fixture=subagent-approvals&id=child')
  await expect(picker(page)).toBeVisible()
  await expect(picker(page)).toContainText('git push origin first')
  await expect(picker(page)).not.toContainText('cwd:')
  await expect(
    page.getByRole('status', { name: 'Explore is waiting' }),
  ).toBeVisible()
  await expect(picker(page)).not.toContainText('git push origin sibling')
  await expect(page.getByRole('button', { name: 'Back to parent' })).toBeVisible()
  await note(page).fill('Use the test remote')
  await note(page).press('ControlOrMeta+Enter')
  await expect(picker(page)).toContainText('git push origin second')
  await expect(note(page)).toHaveText('')
  expect((await mutations(page))[0]).toEqual({
    name: 'chat:approveTool',
    args: {
      sessionId: 'parent',
      childSessionId: 'child',
      toolCallId: 'first',
      approvalId: 'first',
      approved: true,
      note: 'Use the test remote',
    },
  })
  await resolveApproval(page)
  await page.getByRole('button', { name: 'View parent', exact: true }).click()
  await expect(picker(page)).toContainText('Sub-agent: Explore')
  await expect(picker(page)).toContainText('git push origin second')
  await picker(page).getByRole('option', { name: /^Decline/ }).click()
  await expect(picker(page)).toContainText('git push origin sibling')
  await resolveApproval(page)
  await page.getByRole('button', { name: 'View child', exact: true }).click()
  await expect(picker(page)).toHaveCount(0)
  await expect(
    page.getByRole('status', { name: 'Explore is working' }),
  ).toBeVisible()
  expect((await mutations(page))[1].args).toMatchObject({
    sessionId: 'parent',
    childSessionId: 'child',
    toolCallId: 'second',
    approved: false,
  })
})

test('a review link selects a later sub-agent approval', async ({ page }) => {
  const params = new URLSearchParams({
    fixture: 'subagent-approvals',
    id: 'child',
    approval: JSON.stringify(['second', 'second']),
  })
  await page.goto('/?' + params)
  await expect(picker(page)).toContainText('git push origin second')
  await expect(moreOptions(page)).toBeVisible()
  await expect(picker(page)).not.toContainText('git push origin first')
  await expect(await mutations(page)).toEqual([])
})

test('a review link opens the picker over an active composer draft', async ({ page }) => {
  await page.goto('/?fixture=subagent-approvals&id=parent&localApproval&delayedApprovals')
  await composer(page).fill('Keep this draft')
  await releaseApprovals(page)
  await expect(review(page)).toBeVisible()
  await page.evaluate(() => {
    const url = new URL(location.href)
    url.searchParams.set('approval', JSON.stringify(['local', 'local']))
    history.pushState(null, '', url)
  })
  await expect(picker(page)).toContainText('git push origin local')
  await expect(actions(page)).toBeFocused()
  await picker(page).getByRole('button', { name: 'Hide', exact: true }).click()
  await expect(composer(page)).toHaveText('Keep this draft')
})

test('displays the shared session alias in shell approvals', async ({ page }) => {
  await page.goto('/?fixture=subagent-approvals&id=child&sessionApprovalPaths')
  await expect(picker(page).getByText('cwd: session://', { exact: true }))
    .toBeVisible()
  await expect(
    picker(page).getByText('session://tasks/report.txt', { exact: true }),
  )
    .toBeVisible()
  await expect(
    picker(page).getByText('/data/sidecar/sessions/parent-other/report.txt', {
      exact: true,
    }),
  )
    .toBeVisible()
})

test('can remember a directory and an explicitly selected shell prefix together', async ({ page }) => {
  await page.goto('/?fixture=subagent-approvals&id=child&combinedApproval')
  await expect(
    picker(page).getByText('/work/outside', { exact: true }),
  ).toBeVisible()
  await expect(picker(page).getByRole('button', { name: /outside the sandbox/ }))
    .toHaveCount(0)
  await moreOptions(page).click()
  const menu = permissionsMenu(page)
  await expect(menu.getByText('/work/outside', { exact: true })).toBeVisible()
  await expect(menu.getByText('Required', { exact: true })).toHaveCount(1)
  const command = curlPermission(page)
  await expect(command).toHaveAttribute('aria-pressed', 'false')
  await expect(menu.getByRole('button', { name: /outside the sandbox/ })).toHaveCount(1)
  await command.click()
  await expect(command).toHaveAttribute('aria-pressed', 'true')
  expect(await mutations(page)).toEqual([])
  await menu.getByRole('button', { name: 'Allow for session', exact: true }).click()
  expect((await mutations(page))[0].args).toMatchObject({
    toolCallId: 'first',
    approved: true,
    remember: 'paths',
    shellPrefixes: ['curl'],
  })
  await resolveApproval(page)
})

test('discards command selection when More is dismissed and the main action only allows the path', async ({ page }) => {
  await page.goto('/?fixture=subagent-approvals&id=child&combinedApproval')
  const more = moreOptions(page)
  const command = curlPermission(page)
  await more.press('Enter')
  await expect(command).toBeFocused()
  await command.press('Enter')
  await expect(command).toHaveAttribute('aria-pressed', 'true')
  expect(await mutations(page)).toEqual([])
  await command.press('Escape')
  await expect(more).toBeFocused()
  await more.press('Enter')
  await expect(command).toHaveAttribute('aria-pressed', 'false')
  await command.press('Escape')
  await actions(page).press('1')
  expect((await mutations(page))[0].args).toMatchObject({
    toolCallId: 'first',
    approved: true,
  })
  expect((await mutations(page))[0].args).not.toHaveProperty('shellPrefixes')
  expect((await mutations(page))[0].args).not.toHaveProperty('remember')
  await resolveApproval(page)
})

test('can allow an explicitly selected command once from More', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 650 })
  await page.goto('/?fixture=subagent-approvals&id=child&combinedApproval')
  await moreOptions(page).click()
  const command = curlPermission(page)
  await command.click()
  await command.click()
  await expect(command).toHaveAttribute('aria-pressed', 'false')
  await command.click()
  const menu = permissionsMenu(page)
  const allowOnce = menu.getByRole('button', { name: 'Allow once', exact: true })
  await expect(allowOnce).toBeInViewport({ ratio: 1 })
  await command.press('Tab')
  await expect(allowOnce).toBeFocused()
  await page.keyboard.press('ArrowUp')
  await expect(command).toBeFocused()
  await page.keyboard.press('ArrowUp')
  await expect(menu.getByRole('button', { name: 'Always allow this agent' }))
    .toBeFocused()
  await page.keyboard.press('ArrowDown')
  await expect(command).toBeFocused()
  await expect(command).toHaveAttribute('aria-pressed', 'true')
  await page.keyboard.press('ArrowDown')
  await expect(allowOnce).toBeFocused()
  expect(await mutations(page)).toEqual([])
  await allowOnce.press('Enter')
  const [approval] = await mutations(page)
  expect(approval.args).toMatchObject({
    toolCallId: 'first',
    approved: true,
    shellPrefixes: ['curl'],
  })
  expect(approval.args).not.toHaveProperty('remember')
  expect(approval.args).not.toHaveProperty('rememberAgent')
  await resolveApproval(page)
})

test('reviews the exact host command, directory and reason for direct and exec calls', async ({ page }) => {
  for (const exec of [false, true]) {
    await page.goto(
      '/?fixture=subagent-approvals&id=child&hostRequest'
        + (exec ? '&workspaceExec' : ''),
    )
    const prompt = picker(page)
    await expect(prompt.getByText('Run outside the sandbox', { exact: true }))
      .toBeVisible()
    await expect(prompt).toContainText('npm install electron --no-audit --no-fund')
    await expect(prompt).toContainText('/work/repo/.test-elec')
    await expect(prompt).toContainText('Download Electron')
    await expect(actions(page)).toBeInViewport({ ratio: 1 })
    await actions(page).press('2')
    expect((await mutations(page))[0].args).toMatchObject({
      toolCallId: exec ? 'cell/workspace/first' : 'first',
      approved: false,
    })
  }
})

test('discloses the full path list and can save the verified paths permanently', async ({ page }) => {
  await page.goto('/?fixture=subagent-approvals&id=child&manyApprovalPaths')
  const prompt = picker(page)
  const last = '/work/outside/path-13.txt'
  await expect(prompt.getByText(last, { exact: true })).toHaveCount(0)
  await prompt.getByRole('button', { name: /Show all.*Paths requiring approval/ }).click()
  await expect(prompt.getByText(last, { exact: true })).toBeAttached()
  await moreOptions(page).click()
  const menu = permissionsMenu(page)
  await expect(menu.getByText(last, { exact: true })).toBeAttached()
  await menu.getByRole('button', { name: 'Always allow this agent' }).click()
  expect((await mutations(page))[0].args).toMatchObject({
    toolCallId: 'first',
    approved: true,
    rememberAgent: {
      agentId: 'explore-agent',
      list: 'paths',
      values: expect.arrayContaining([last]),
    },
  })
  await resolveApproval(page)
  await expect(prompt).toContainText('git push origin second')
})

test('shows a nested shell approval and restores it on reload', async ({ page }) => {
  await page.goto(
    '/?fixture=subagent-approvals&id=parent&localApproval&workspaceExec',
  )
  await expect(picker(page)).toContainText('git push origin local')
  await page.reload()
  await expect(picker(page)).toContainText('git push origin local')
  await expect(page.getByText('PRIVATE_SCRIPT_SOURCE')).toHaveCount(0)
  await picker(page).getByRole('option', { name: /^Decline/ }).click()
  expect((await mutations(page))[0].args).toMatchObject({
    toolCallId: 'cell/workspace/local',
    approved: false,
  })
})

test('opens approval when the empty composer is focused', async ({ page }) => {
  await page.goto('/?fixture=subagent-approvals&id=parent&delayedApprovals')
  const editor = composer(page)
  await editor.focus()
  await expect(editor).toBeFocused()
  await expect(editor).toHaveText('')

  await releaseApprovals(page)
  await expect(picker(page)).toBeVisible()
  const options = actions(page)
  await expect(options).toBeFocused()
  await expect(review(page)).toHaveCount(0)
})

test('navigates question choices and context with the keyboard', async ({ page }) => {
  await page.goto('/?fixture=subagent-approvals&id=parent&question')
  const options = page.getByRole('radiogroup', { name: 'Which option?' })
  const recommended = options.getByRole('radio', { name: '1 B Recommended' })
  const other = options.getByRole('radio', { name: '2 A' })
  const skip = page.getByRole('button', { name: 'Skip', exact: true })
  const next = page.getByRole('button', { name: 'Next', exact: true })
  await expect(recommended).toBeFocused()
  await expect(recommended).not.toBeChecked()
  await expect(options.getByRole('radio').first()).toHaveAccessibleName(
    '1 B Recommended',
  )
  await expect(next).toBeDisabled()
  await page.keyboard.press('Shift+Tab')
  await expect(skip).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(recommended).toBeFocused()
  await page.keyboard.press('ArrowDown')
  await expect(other).toBeFocused()
  await expect(other).not.toBeChecked()
  await page.keyboard.press('Space')
  await expect(other).toBeChecked()
  await page.keyboard.press('ArrowUp')
  await expect(recommended).toBeFocused()
  await expect(other).toBeChecked()
  await page.keyboard.press('1')
  await expect(recommended).toBeChecked()

  const context = page.getByRole('textbox', { name: 'Additional context' })
  await page.keyboard.press('Tab')
  await expect(context).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(next).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(skip).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(recommended).toBeFocused()
  await page.keyboard.press('Shift+Tab')
  await expect(skip).toBeFocused()
  await page.keyboard.press('Shift+Tab')
  await expect(next).toBeFocused()

  await page.keyboard.press('ArrowRight')
  const multiple = page.getByRole('group', { name: 'Which options?' })
  const first = multiple.getByRole('checkbox', { name: '1 C Recommended' })
  const middle = multiple.getByRole('checkbox', { name: '2 A' })
  const last = multiple.getByRole('checkbox', { name: '3 B' })
  await expect(first).toBeFocused()
  await expect(first).not.toBeChecked()

  for (const choice of [middle, last, first]) {
    await page.keyboard.press('ArrowDown')
    await expect(choice).toBeFocused()
    await expect(choice).not.toBeChecked()
  }
  await page.keyboard.press('ArrowUp')
  await expect(last).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(last).toBeChecked()
  await page.keyboard.press('ArrowUp')
  await expect(middle).toBeFocused()
  await expect(middle).not.toBeChecked()
  await page.keyboard.press('Space')
  await expect(middle).toBeChecked()
  await expect(last).toBeChecked()
})

test('skips to the next question and submits when skipping the last one', async ({ page }) => {
  await page.goto('/?fixture=subagent-approvals&id=parent&question')
  const answerPicker = page.locator('[data-slot="answer-picker"]')
  const skip = answerPicker.getByRole('button', { name: 'Skip', exact: true })
  const firstChoice = answerPicker.getByRole('checkbox', {
    name: '1 C Recommended',
  })

  await skip.click()
  await expect(firstChoice).toBeFocused()
  await expect(answerPicker.getByText('1/2 complete')).toBeVisible()
  expect(await mutations(page)).toEqual([])

  await skip.click()
  await expect(answerPicker).toHaveCount(0)
  expect(await mutations(page)).toEqual([
    {
      name: 'chat:answerQuestions',
      args: {
        sessionId: 'parent',
        toolCallId: 'question',
        answers: [
          { questionIndex: 0, skipped: true },
          { questionIndex: 1, skipped: true },
        ],
      },
    },
  ])
})

test('returns to an unanswered question when skipping out of order', async ({ page }) => {
  await page.goto('/?fixture=subagent-approvals&id=parent&question')
  const answerPicker = page.locator('[data-slot="answer-picker"]')
  await answerPicker.getByRole('button', { name: 'Next question' }).click()
  await answerPicker.getByRole('button', { name: 'Skip', exact: true }).click()

  await expect(answerPicker.getByRole('radio', { name: '1 B Recommended' })).toBeFocused()
  await expect(answerPicker.getByText('1/2 complete')).toBeVisible()
  expect(await mutations(page)).toEqual([])
})

test('hides questions without resolving them and reopens the saved answer', async ({ page }) => {
  await page.goto('/?fixture=subagent-approvals&id=parent&question')
  const answerPicker = page.locator('[data-slot="answer-picker"]')
  const option = answerPicker.getByRole('radio', { name: '2 A' })
  const reviewQuestions = page.getByRole('button', { name: 'Review questions' })
  const context = answerPicker.getByRole('textbox', { name: 'Additional context' })
  await option.click()
  await context.fill('Keep this context')

  const hide = answerPicker.getByRole('button', { name: 'Hide', exact: true })
  await hide.click()
  await expect(answerPicker).toHaveCount(0)
  await expect(composer(page)).toBeFocused()
  await expect(reviewQuestions).toBeInViewport()
  expect(await mutations(page)).toEqual([])

  await reviewQuestions.click()
  await expect(answerPicker.getByRole('radio', { name: '1 B Recommended' })).toBeFocused()
  await expect(option).toBeChecked()
  await expect(context).toHaveValue('Keep this context')
  await expect(reviewQuestions).toHaveCount(0)

  const close = answerPicker.getByRole('button', { name: 'Abort agent turn' })
  await close.click()
  await expect(answerPicker).toHaveCount(0)
  await expect(reviewQuestions).toHaveCount(0)
  expect(await mutations(page)).toEqual([
    {
      name: 'chat:stopStream',
      args: { sessionId: 'parent', execution: { streamId: 'parent_stream' } },
    },
  ])
})

test('keeps an automatic approval stable while work expands and collapses', async ({ page }) => {
  // Keep room above the docked approval so upward expansion leaves the header mounted.
  await page.setViewportSize({ width: 1000, height: 1050 })
  await page.goto(
    '/?fixture=subagent-approvals&id=parent&localApproval&history',
  )
  await expect(picker(page)).toBeVisible()
  const summary = page.locator('[data-slot="work-block"]')
  await expect(summary).toBeInViewport({ ratio: 1 })
  // Make the work details taller than the dock's unstick threshold.
  await page.addStyleTag({
    content:
      '[data-work-id] > [data-slot="virtualized-row-transition"] > div > * { min-height: 220px }',
  })

  const transitions = page.locator(
    '[data-work-id] [data-slot="virtualized-row-transition"][data-state]',
  )
  const originalPicker = await picker(page).elementHandle()
  await summary.evaluate((button) => (button as HTMLButtonElement).click())
  await expect(transitions.first()).toBeAttached()
  await expect(transitions).toHaveCount(0)
  await expect(summary).toHaveAttribute('aria-expanded', 'true')
  expect(await originalPicker.evaluate((element) => element.isConnected)).toBe(
    true,
  )

  await summary.evaluate((button) => (button as HTMLButtonElement).click())
  await expect(transitions).toHaveCount(0)
  await expect(summary).toHaveAttribute('aria-expanded', 'false')
  expect(await originalPicker.evaluate((element) => element.isConnected)).toBe(
    true,
  )
})

test('restores note drafts and approval navigation when moving between views', async ({ page }) => {
  await page.goto('/?fixture=subagent-approvals&id=child')
  await note(page).fill('Shared child note')
  await page.getByRole('button', { name: 'View parent', exact: true }).click()
  await expect(note(page)).toHaveText('Shared child note')
  await page.getByRole('button', { name: 'View child', exact: true }).click()
  await expect(note(page)).toHaveText('Shared child note')
  const options = actions(page)
  await expect(options).toBeFocused()
  const deny = picker(page).getByRole('option', { name: /^Decline/ })
  const abort = picker(page).getByRole('option', { name: /^Stop turn/ })
  await deny.hover()
  await expect(deny).toHaveAttribute('aria-selected', 'true')
  await page.keyboard.press('ArrowDown')
  await expect(abort).toHaveAttribute('aria-selected', 'true')
  await page.keyboard.press('ArrowUp')
  await expect(deny).toHaveAttribute('aria-selected', 'true')

  await page.keyboard.press('Tab')
  await expect(moreOptions(page)).toBeFocused()
  const allow = picker(page).getByRole('option', { name: 'Allow', exact: true })
  await expect(allow).toHaveAttribute('aria-selected', 'true')
  await page.keyboard.press('Tab')
  await expect(note(page)).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(options).toBeFocused()
  await page.keyboard.press('Shift+Tab')
  await expect(note(page)).toBeFocused()
  await page.keyboard.press('Shift+Tab')
  await expect(moreOptions(page)).toBeFocused()
  await page.keyboard.press('Shift+Tab')
  await expect(options).toBeFocused()
  await expect(allow).toHaveAttribute('aria-selected', 'true')
  await deny.hover()
  await moreOptions(page).hover()
  await expect(allow).toHaveAttribute('aria-selected', 'true')
  expect(await mutations(page)).toEqual([])
})

test('remembers a local approval through the shared parent policy', async ({ page }) => {
  await page.goto('/?fixture=subagent-approvals&id=child')
  const details = moreOptions(page)
  await expect(details).toHaveAttribute('aria-expanded', 'false')
  await details.press('Enter')
  const menu = permissionsMenu(page)
  await expect(menu.getByText('git push', { exact: true })).toBeVisible()
  await expect(menu.getByText('Run shell command', { exact: true })).toBeVisible()
  await expect(menu.getByText('Required', { exact: true })).toBeVisible()
  await expect(menu.getByRole('button', { name: 'Allow once', exact: true }))
    .toBeFocused()
  expect(await mutations(page)).toEqual([])
  await page.keyboard.press('ArrowDown')
  await expect(menu.getByRole('button', { name: 'Allow for session' })).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(picker(page)).toContainText('git push origin second')
  expect((await mutations(page))[0].args).toMatchObject({
    sessionId: 'parent',
    childSessionId: 'child',
    toolCallId: 'first',
    approved: true,
    remember: 'patterns',
  })
  await resolveApproval(page)
})

test('aborts only the viewed child', async ({ page }) => {
  await page.goto('/?fixture=subagent-approvals&id=child')
  await picker(page)
    .getByRole('option', { name: /^Stop turn/ })
    .click()
  await expect(picker(page)).toHaveCount(0)
  await expect(page.locator('[data-slot="activity-indicator"]')).toHaveCount(0)
  expect((await mutations(page))[0]).toEqual({
    name: 'chat:stopStream',
    args: { sessionId: 'child', execution: { streamId: 'child_stream' } },
  })
  await composer(page).fill('Continue here')
  await page.getByRole('button', { name: 'Send', exact: true }).click()
  await expect(composer(page)).toHaveText('')
  expect((await mutations(page))[1]).toMatchObject({
    name: 'chat:sendMessage',
    args: { sessionId: 'child', content: 'Continue here' },
  })
  await page.getByRole('button', { name: 'View parent', exact: true }).click()
  await expect(picker(page)).toContainText('git push origin sibling')
})

test('combines busy typing activity with agent status in the same indicator', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/?fixture=subagent-approvals&id=child&typing=5')
  const activity = page.locator('[data-slot="activity-indicator"]')
  await expect(activity).toHaveText('5 people are typing·Explore is waiting')
  await expect(activity).toHaveAttribute(
    'title',
    'Alice, Bob, Carol, Dave, Eve are typing · Explore is waiting',
  )
  await page.getByRole('button', { name: 'Stop typing', exact: true }).click()
  await expect(activity).toHaveText('Explore is waiting')
  await expect(page.locator('[data-slot="waiting-indicator"]')).toHaveCount(0)
})

test('restores the request and note after an approval fails', async ({ page }) => {
  await page.goto('/?fixture=subagent-approvals&id=child')
  await page
    .getByRole('button', { name: 'Fail next approval', exact: true })
    .click()
  await note(page).fill('Retain this note')
  await note(page).press('ControlOrMeta+Enter')
  await expect(picker(page)).toContainText('git push origin second')
  await resolveApproval(page)
  await expect(picker(page)).toContainText('git push origin first')
  await expect(note(page)).toHaveText('Retain this note')
})

test('a failed decision stays deferred when the composer is active again', async ({ page }) => {
  await page.goto('/?fixture=subagent-approvals&id=parent&delayedApprovals')
  const editor = composer(page)
  await editor.fill('Keep drafting')
  await releaseApprovals(page)
  await review(page).click()
  await page
    .getByRole('button', { name: 'Fail next approval', exact: true })
    .click()
  await note(page).fill('Retry this note')
  await note(page).press('ControlOrMeta+Enter')
  await expect(editor).toBeFocused()
  await resolveApproval(page)
  await expect(page.getByText('Fixture approval failure')).toBeVisible()
  await expect(picker(page)).toHaveCount(0)
  await expect(editor).toHaveText('Keep drafting')

  await review(page).click()
  await expect(picker(page)).toContainText('git push origin first')
  await expect(note(page)).toHaveText('Retry this note')
})

test('keeps approval controls unavailable to non-admins', async ({ page }) => {
  await page.goto('/?fixture=subagent-approvals&id=child&nonAdmin')
  await expect(page.getByRole('button', { name: 'Back to parent' })).toBeVisible()
  await expect(picker(page)).toHaveCount(0)
})

test('keeps typing and sends chat messages independently of the current approval', async ({ page }) => {
  await page.goto(
    '/?fixture=subagent-approvals&id=parent&localApproval&delayedApprovals',
  )
  const editor = composer(page)
  await editor.fill('Keep this draft')
  await page.keyboard.press('End')
  await releaseApprovals(page)
  await expect(review(page)).toBeVisible()
  await expect(picker(page)).toHaveCount(0)
  await expect(editor).toBeFocused()
  await page.keyboard.press('1')
  await expect(editor).toHaveText('Keep this draft1')
  expect(await mutations(page)).toEqual([])

  await review(page).click()
  await expect(picker(page)).toContainText('git push origin local')
  await expect(actions(page)).toBeFocused()
  await expect(note(page)).toHaveText('')
  await note(page).fill('Use the test remote')

  const hide = picker(page).getByRole('button', { name: 'Hide', exact: true })
  await hide.focus()
  await page.keyboard.press('Enter')
  await expect(editor).toBeFocused()
  await expect(editor).toHaveText('Keep this draft1')
  await page.getByRole('button', { name: 'Send', exact: true }).click()
  await expect(editor).toHaveText('')
  await page.getByRole('button', { name: 'Stop typing', exact: true }).focus()
  await expect(review(page)).toBeVisible()
  await expect(picker(page)).toHaveCount(0)
  expect(await mutations(page)).toEqual([
    {
      name: 'chat:sendMessage',
      args: {
        sessionId: 'parent',
        content: 'Keep this draft1',
        clientSendId: expect.any(String),
        fileLinks: [],
      },
    },
  ])

  await review(page).press('Enter')
  await expect(picker(page)).toContainText('git push origin local')
  await expect(actions(page)).toBeFocused()
  await expect(note(page)).toHaveText('Use the test remote')
  await actions(page).dispatchEvent('keydown', { key: 'Enter', repeat: true })
  await actions(page).dispatchEvent('keydown', { key: '1', isComposing: true })
  await note(page).focus()
  await note(page).dispatchEvent('keydown', {
    key: 'Escape',
    isComposing: true,
  })
  expect(await mutations(page)).toHaveLength(1)
  await expect(note(page)).toBeFocused()
  const allow = picker(page).getByRole('option', { name: /^Allow(?:\s+1)?$/ })
  await expect(allow).toHaveAttribute('aria-selected', 'true')
  await picker(page)
    .getByRole('option', { name: /^Decline/ })
    .dispatchEvent('pointermove', { pointerType: 'mouse' })
  await expect(allow).toHaveAttribute('aria-selected', 'true')
  await note(page).press('ControlOrMeta+Enter')
  await expect
    .poll(() => mutations(page))
    .toContainEqual({
      name: 'chat:approveTool',
      args: {
        sessionId: 'parent',
        toolCallId: 'local',
        approvalId: 'local',
        approved: true,
        note: 'Use the test remote',
      },
    })
  await resolveApproval(page)
})

test('keeps the fullscreen draft open until the user chooses to review', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem(
      'corvori-composer-drafts:owner',
      JSON.stringify({
        parent: {
          document: {
            type: 'doc',
            content: [{
              type: 'paragraph',
              content: [{ type: 'text', text: 'Keep this draft' }],
            }],
          },
          updatedAt: Date.now(),
        },
      }),
    )
  })
  await page.goto('/?fixture=subagent-approvals&id=parent&delayedApprovals')
  const editor = composer(page)
  await expect(editor).toHaveText('Keep this draft')
  await page.getByRole('button', { name: 'Full screen', exact: true }).click()
  const expanded = page.getByRole('dialog', { name: 'Expanded editor' })
  await expect(expanded).toBeVisible()

  await releaseApprovals(page)
  const expandedReview = expanded.getByRole('button', {
    name: 'Review approval',
  })
  await expect(expandedReview).toBeVisible()
  await expect(picker(page)).toHaveCount(0)
  await expandedReview.click()
  await expect(expanded).toHaveCount(0)
  await expect(actions(page)).toBeFocused()

  await picker(page).getByRole('button', { name: 'Hide', exact: true }).click()
  await expect(picker(page)).toHaveCount(0)
  await expect(editor).toBeFocused()
  await expect(editor).toHaveText('Keep this draft')
  await page.getByRole('button', { name: 'Full screen', exact: true }).click()
  await expect(expandedReview).toBeVisible()
})

test('remembering a path skips the overlapping pending prompt', async ({ page }) => {
  await page.goto('/?fixture=subagent-approvals&id=child&pathOverlap')
  await moreOptions(page).click()
  await permissionsMenu(page).getByRole('button', { name: 'Allow for session' }).click()
  await expect(picker(page)).toContainText('git push origin first')
  await resolveApproval(page)
  await expect(picker(page)).toHaveCount(0)
  expect((await mutations(page))[0].args.remember).toBe('paths')
})

test('scrolls long session permission lists inside their dialogs', async ({ page }) => {
  await page.setViewportSize({ width: 900, height: 480 })
  await page.goto(
    '/?fixture=subagent-approvals&id=parent&sessionPermissions&delayedApprovals',
  )

  for (
    const [title, last] of [
      ['Allowed Commands', 'command-13'],
      ['Allowed Paths', '/work/outside/path-13.txt'],
    ] as const
  ) {
    await page.getByRole('button', { name: title }).click()
    const dialog = page.getByRole('dialog', { name: title })
    const entry = dialog.getByRole('button', { name: `Remove approval for ${last}` })
    await expect(entry).not.toBeInViewport()
    await entry.scrollIntoViewIfNeeded()
    await expect(entry).toBeInViewport({ ratio: 1 })
    await expect(dialog).toBeInViewport({ ratio: 1 })
    await expect(dialog.getByRole('heading', { name: title })).toBeInViewport({
      ratio: 1,
    })
    await dialog.getByRole('button', { name: 'Close', exact: true }).click()
  }
})
