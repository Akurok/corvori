import { mcpToolSelectionKey } from '@cv/core/mcp-tool-selection'
import { expect, test } from '@playwright/test'

const docsSelection = mcpToolSelectionKey({ id: 'docs' }, { name: 'lookup' })
const offlineSelection = mcpToolSelectionKey({ id: 'offline' }, { name: 'lookup' })

const labels = [
  'Ask questions',
  'Visualize',
  'Wait',
  'Read attachments',
  'Process attachments',
  'Delegate tasks',
  'Web fetch',
  'Web search',
  'Read files',
  'Edit files',
  'Shell',
  'Todo list',
  'MCP access',
  'Skills',
]

test('only the active tool settings panel scrolls below fixed tab triggers', async ({
  page,
}) => {
  await page.goto('/?fixture=tool-settings')
  const tabs = page.getByRole('tablist', { name: 'Tool settings' })
  const tools = page.getByRole('tabpanel', { name: 'Tools', exact: true })
  const triggerBounds = () =>
    tabs.getByRole('tab').evaluateAll((buttons) =>
      buttons.map((button) => button.getBoundingClientRect().toJSON()),
    )
  const initialBounds = await triggerBounds()
  await tools.hover({ position: { x: 90, y: 120 } })
  await page.mouse.wheel(0, 230)
  await expect.poll(() => tools.evaluate((panel) => panel.scrollTop))
    .toBeGreaterThan(0)
  expect(await triggerBounds()).toEqual(initialBounds)

  const mcpTab = tabs.getByRole('tab', { name: 'MCP' })
  const { scrollTop, fadingPositions, hidden } = await mcpTab.evaluate(
    async (button, panelId) => {
      const panel = document.getElementById(panelId!)!
      const scrollTop = panel.scrollTop
      const fadingPositions: number[] = []
      ;(button as HTMLButtonElement).click()
      for (let frame = 0; frame < 60 && !panel.hidden; frame++) {
        await new Promise(requestAnimationFrame)
        const opacity = Number(getComputedStyle(panel).opacity)
        if (!panel.hidden && opacity > 0 && opacity < 1) {
          fadingPositions.push(panel.scrollTop)
        }
      }
      return { scrollTop, fadingPositions, hidden: panel.hidden }
    },
    await tools.getAttribute('id'),
  )
  expect(new Set(fadingPositions)).toEqual(new Set([scrollTop]))
  expect(hidden).toBe(true)
  const mcp = page.getByRole('tabpanel', { name: 'MCP' })
  await expect(mcp.getByRole('checkbox', { name: 'Docs lookup' })).toBeVisible()
  expect(await mcp.evaluate((panel) => panel.scrollHeight)).toBe(
    await mcp.evaluate((panel) => panel.clientHeight),
  )
  expect(await triggerBounds()).toEqual(initialBounds)

  await tabs.getByRole('tab', { name: 'Approvals' }).click()
  await expect(page.getByRole('tabpanel', { name: 'Approvals' })).toBeVisible()
  expect(await triggerBounds()).toEqual(initialBounds)

  await tabs.getByRole('tab', { name: 'Tools' }).click()
  await expect.poll(() => tools.evaluate((panel) => panel.scrollTop)).toBe(0)
  expect(await triggerBounds()).toEqual(initialBounds)
})

test('approval settings are visible and editable in the Approvals tab', async ({
  page,
}) => {
  await page.goto('/?fixture=tool-settings')
  const approvals = page.getByRole('tab', { name: 'Approvals', exact: true })
  await approvals.click()
  const panel = page.getByRole('tabpanel', { name: 'Approvals', exact: true })
  await expect(panel).toBeVisible()
  await panel
    .getByRole('textbox', { name: 'Command prefix', exact: true })
    .fill('bun test')
  await panel
    .getByRole('button', { name: 'Add command prefix', exact: true })
    .click()
  await expect(
    panel.getByRole('textbox', { name: 'Path', exact: true }),
  ).toBeVisible()
  await page.getByRole('tab', { name: 'Tools', exact: true }).click()
  await approvals.click()
  await expect(
    panel.getByRole('button', { name: 'Remove bun test', exact: true }),
  ).toBeVisible()
  await panel
    .getByRole('button', { name: 'Remove bun test', exact: true })
    .click()
  await expect(
    panel.getByRole('button', { name: 'Remove bun test', exact: true }),
  ).toHaveCount(0)
})

test('readable capability labels and master selection persist independently of external MCP tools', async ({
  page,
}) => {
  await page.goto('/?fixture=tool-settings')
  for (const label of labels)
    await expect(
      page.getByRole('checkbox', { name: label, exact: true }),
    ).not.toBeChecked()
  await expect(
    page.getByRole('checkbox', { name: 'write_file', exact: true }),
  ).toHaveCount(0)
  const all = page.getByRole('checkbox', {
    name: 'All built-in tools',
    exact: true,
  })
  await all.click()
  for (const label of labels)
    await expect(
      page.getByRole('checkbox', { name: label, exact: true }),
    ).toBeChecked()
  await expect(page.getByLabel('Saved selection')).toContainText('"plan"')
  await page.getByRole('tab', { name: 'MCP', exact: true }).click()
  await page.getByRole('checkbox', { name: 'Docs lookup', exact: true }).click()
  await page.getByRole('tab', { name: 'Tools', exact: true }).click()
  await all.click()
  await expect(page.getByLabel('Saved selection')).toHaveText(JSON.stringify([docsSelection]))
  for (const label of labels)
    await expect(
      page.getByRole('checkbox', { name: label, exact: true }),
    ).not.toBeChecked()
  await page
    .getByRole('checkbox', { name: 'MCP & Skills', exact: true })
    .click()
  await expect(
    page.getByRole('checkbox', { name: 'MCP access', exact: true }),
  ).toBeChecked()
  await expect(
    page.getByRole('checkbox', { name: 'Skills', exact: true }),
  ).toBeChecked()
  await expect(
    page.getByRole('checkbox', { name: 'Shell', exact: true }),
  ).not.toBeChecked()
  await page.getByRole('button', { name: 'Save selection' }).click()
  await page.reload()
  await expect(
    page.getByRole('checkbox', { name: 'MCP access', exact: true }),
  ).toBeChecked()
  await expect(
    page.getByRole('checkbox', { name: 'Skills', exact: true }),
  ).toBeChecked()
  await expect(page.getByLabel('Saved selection')).toHaveText(
    JSON.stringify(['mcp_access', 'skills', docsSelection]),
  )
})

test('file editing and shell are grouped without selecting read access', async ({
  page,
}) => {
  await page.goto('/?fixture=tool-settings')
  await page.getByRole('checkbox', { name: 'Edit files', exact: true }).focus()
  await page.keyboard.press('Space')
  await expect(
    page.getByRole('checkbox', { name: 'Edit files', exact: true }),
  ).toBeChecked()
  await page.getByRole('checkbox', { name: 'Shell', exact: true }).click()
  await expect(
    page.getByRole('checkbox', { name: 'Read files', exact: true }),
  ).not.toBeChecked()
  await expect(page.getByLabel('Saved selection')).toHaveText(
    '["edit_files","shell"]',
  )
  await page.getByRole('checkbox', { name: 'Workspace', exact: true }).click()
  await expect(
    page.getByRole('checkbox', { name: 'Read files', exact: true }),
  ).toBeChecked()
  await page.getByRole('checkbox', { name: 'Workspace', exact: true }).click()
  await expect(page.getByLabel('Saved selection')).toHaveText('[]')
})

test('the master checkbox preserves saved external choices absent from discovery', async ({
  page,
}) => {
  const choices = [offlineSelection, 'mcp_server:offline']
  await page.addInitScript((selection) =>
    localStorage.setItem('tool-settings-fixture', JSON.stringify(selection)),
    choices,
  )
  await page.goto('/?fixture=tool-settings')
  const all = page.getByRole('checkbox', {
    name: 'All built-in tools',
    exact: true,
  })
  await all.click()
  await expect(all).toBeChecked()
  await all.click()
  await expect(page.getByLabel('Saved selection')).toHaveText(
    JSON.stringify(choices),
  )
})

test('attachment processing is an independent opt-in', async ({ page }) => {
  await page.goto('/?fixture=tool-settings')
  const processing = page.getByRole('checkbox', {
    name: 'Process attachments',
    exact: true,
  })
  await expect(processing).not.toBeChecked()
  await processing.click()
  await expect(page.getByLabel('Saved selection')).toHaveText(
    '["process_attachments"]',
  )
  await expect(
    page.getByRole('checkbox', { name: 'Read attachments', exact: true }),
  ).not.toBeChecked()
  await page.getByRole('button', { name: 'Save selection' }).click()
  await page.reload()
  await expect(processing).toBeChecked()
})

test('built-in and MCP name clashes disable only the opposing checkbox', async ({ page }) => {
  await page.goto('/?fixture=tool-settings&collision')
  const toolsTab = page.getByRole('tab', { name: 'Tools', exact: true })
  const mcpTab = page.getByRole('tab', { name: 'MCP', exact: true })
  const builtin = page.getByRole('checkbox', { name: 'Web fetch', exact: true })
  const external = page.getByRole('checkbox', {
    name: 'web_fetch',
    exact: true,
  })

  await builtin.check()
  await mcpTab.click()
  await expect(external).toBeDisabled()
  await expect(external).not.toBeChecked()
  await expect(external).toHaveAccessibleDescription(
    'Fetch through the external MCP server. Tool name clashes with a built-in tool. Either rename this tool or disable the built-in one to enable it.',
  )
  const allMcp = page.getByRole('checkbox', {
    name: 'All MCP tools',
    exact: true,
  })
  await allMcp.check()
  await expect(external).not.toBeChecked()
  await expect(page.getByRole('checkbox', { name: 'Docs lookup' }))
    .toBeChecked()

  await toolsTab.click()
  await builtin.uncheck()
  await mcpTab.click()
  await expect(external).toBeEnabled()
  await expect(external).not.toBeChecked()
  await external.check()

  await toolsTab.click()
  await expect(builtin).toBeDisabled()
  await expect(builtin).toHaveAccessibleDescription(
    /Tool name clashes with an enabled MCP tool/,
  )
  await page.getByRole('checkbox', { name: 'All built-in tools', exact: true })
    .check()
  await expect(builtin).not.toBeChecked()
  await mcpTab.click()
  await external.uncheck()
  await toolsTab.click()
  await expect(builtin).toBeEnabled()
  await expect(builtin).not.toBeChecked()
})
