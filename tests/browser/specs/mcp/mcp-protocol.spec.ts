import { expect, type Locator, test } from '@playwright/test'
import { json } from 'node:stream/consumers'

async function waitForExpanded(trigger: Locator) {
  await expect(trigger).toHaveAttribute('aria-expanded', 'true')
  await expect
    .poll(() =>
      trigger.evaluate((button) => {
        const panel = document.getElementById(
          button.getAttribute('aria-controls') ?? '',
        )
        return (
          panel?.style.gridTemplateRows === '1fr'
          && panel.getAnimations().length === 0
        )
      })
    )
    .toBe(true)
}

test('mixed MCP content renders literally, reports errors, and never fetches resource links', async ({ page }) => {
  const requests: string[] = []
  page.on('request', (request) => {
    if (request.url().includes('never-fetch.invalid')) {
      requests.push(request.url())
    }
  })
  await page.goto('/?fixture=mcp-protocol')
  await expect(page.getByRole('alert')).toContainText(
    'MCP server reported a tool error',
  )
  await expect(
    page.getByText('<script>window.fixtureInjected = true</script> λ😀', {
      exact: true,
    }),
  ).toBeVisible()
  expect(
    await page.evaluate(
      () => (window as unknown as { fixtureInjected?: boolean }).fixtureInjected,
    ),
  ).toBeUndefined()
  await expect(
    page.getByRole('img', { name: 'Image returned by MCP server' }),
  ).toBeVisible()
  await expect(page.locator('audio')).toHaveCount(1)
  await expect(
    page.getByText('Embedded resource output', { exact: true }),
  ).toBeVisible()
  await expect(
    page.getByText(
      'Unsupported content type: future-block. Preserved as an artifact.',
    ),
  ).toBeVisible()
  await expect(page.getByText('Finding', { exact: true })).toBeVisible()
  await expect(page.getByText('42', { exact: true })).toBeVisible()
  await expect(
    page.getByRole('button', {
      name: 'Download MCP result (JSON)',
    }),
  ).toHaveCount(0)
  const download = page.getByRole('button', {
    name: 'Download content block (JSON)',
  })
  const event = page.waitForEvent('download')
  await download.click()
  const artifact = await event
  const fullBlock = await json(await artifact.createReadStream())
  expect(fullBlock).toEqual({
    type: 'future-block',
    payload: 'Preserved unknown format',
  })
  expect(requests).toEqual([])
  await page.screenshot({
    path: '/tmp/corvori-stage4-mcp-content.png',
    fullPage: true,
  })
})

for (const tool of ['call_mcp_tool', 'mcp_protocol']) {
  test(`${tool} loads full stored output inline only on request`, async ({ page }) => {
    let reads = 0
    let releaseRead!: () => void
    const readPending = new Promise<void>((resolve) => {
      releaseRead = resolve
    })
    await page.route('**/mcp-output.json', async (route) => {
      reads++
      await readPending
      await route.fulfill({
        json: {
          kind: 'mcp-result',
          version: 1,
          origin: {
            serverId: 'fixture',
            name: 'binary_session',
            untrusted: true,
          },
          result: {
            content: [{ type: 'text', text: 'Complete retained MCP output' }],
            structuredContent: { finding: 42 },
          },
        },
      })
    })
    await page.goto(`/?fixture=mcp-protocol&view=tool&tool=${tool}`)
    await page
      .getByRole('button', {
        name: tool === 'call_mcp_tool' ? 'binary_session' : tool,
        exact: true,
      })
      .click()
    await expect(
      page.getByText('Full MCP output is stored separately.', { exact: false }),
    ).toHaveCount(0)
    await expect(page.getByText('"origin"', { exact: false })).toHaveCount(0)
    await expect(
      page.getByRole('button', { name: /Load full output|Download MCP result/ }),
    ).toHaveCount(0)
    expect(reads).toBe(0)

    const outputTrigger = page.getByRole('button', { name: 'Output', exact: true })
    await expect(outputTrigger).toHaveAttribute('aria-expanded', 'false')
    await outputTrigger.click()

    const loadingTrigger = page.getByRole('button', { name: 'Loading…', exact: true })
    await expect(loadingTrigger).toBeVisible()
    await expect(loadingTrigger.locator('.text-shimmer')).toHaveCount(1)
    releaseRead()

    await expect(outputTrigger).toHaveAttribute('aria-expanded', 'true')
    await expect(
      page.getByText('Complete retained MCP output', { exact: true }),
    ).toBeVisible()
    await expect(page.getByText('Finding', { exact: true })).toBeVisible()
    await expect(page.getByText('42', { exact: true })).toBeVisible()
    expect(reads).toBe(1)

    await outputTrigger.click()
    await expect(outputTrigger).toHaveAttribute('aria-expanded', 'false')
    await outputTrigger.click()
    await expect(outputTrigger).toHaveAttribute('aria-expanded', 'true')
    expect(reads).toBe(1)

    if (tool === 'call_mcp_tool') {
      await page
        .getByRole('main')
        .screenshot({ path: '/tmp/cv-mcp-loaded-output.png' })
    }
  })
}

test('small MCP results need neither a download nor a full-output button', async ({ page }) => {
  await page.goto('/?fixture=mcp-protocol&view=tool&inline=1')
  await page
    .getByRole('button', { name: 'binary_session', exact: true })
    .click()
  await expect(page.getByText('Retained output', { exact: true })).toBeVisible()
  await expect(
    page.getByRole('button', { name: /Load full output|Download MCP result/ }),
  ).toHaveCount(0)
})

test('compact MCP output deduplicates JSON, discloses details and keeps resource URIs inert', async ({ page }) => {
  const resourceRequests: string[] = []
  page.on('request', (request) => {
    if (request.url().includes('never-fetch.invalid')) {
      resourceRequests.push(request.url())
    }
  })
  await page.goto('/?fixture=mcp-protocol&view=tool&scenario=structured')
  const header = page.getByRole('button', { name: 'rea.search_strings', exact: true })
  await expect(header).toHaveAttribute('aria-expanded', 'false')
  await expect(page.getByRole('tablist', { name: 'Output format' })).toHaveCount(0)
  await expect(page.getByText('Distinct server output')).toHaveCount(0)
  await header.press('Enter')

  await expect(page.getByText('Distinct server output')).toBeVisible()
  await expect(page.getByText('{"notice":"Distinct server JSON"}', { exact: true }))
    .toBeVisible()
  await expect(page.locator('details, summary')).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Raw JSON', exact: true })).toHaveCount(0)
  await expect(page.locator('pre').filter({ hasText: '"coverage"' })).toHaveCount(0)
  await expect(page.getByText('Examined', { exact: true })).toHaveCount(0)

  const grow = page.getByTestId('grow-structured')
  const formatSwitch = page.getByRole('tablist', { name: 'Output format' })
  const treeTab = formatSwitch.getByRole('tab', { name: 'Tree', exact: true })
  const rawTab = formatSwitch.getByRole('tab', { name: 'Raw', exact: true })
  await expect(treeTab).toHaveAttribute('aria-selected', 'true')

  const inputTrigger = page.getByRole('button', { name: 'Input', exact: true })
  const summaryTrigger = page.getByRole('button', { name: 'Summary', exact: true })
  const deliveryTrigger = page.getByRole('button', { name: 'Delivery', exact: true })
  const evidenceTrigger = page.getByRole('button', {
    name: 'complete-evidence',
    exact: true,
  })

  // Wait for the outer tool block open transition to settle before measuring layout.
  await waitForExpanded(header)
  const collapsedHeight = (await grow.boundingBox())!.height

  // Input renders at the top, and sibling sections share left alignment and uniform gaps.
  const [inputBox, summaryBox, deliveryBox, evidenceBox] = await Promise.all([
    inputTrigger.boundingBox(),
    summaryTrigger.boundingBox(),
    deliveryTrigger.boundingBox(),
    evidenceTrigger.boundingBox(),
  ])
  expect(inputBox!.y).toBeLessThan(summaryBox!.y)
  expect(Math.abs(inputBox!.x - summaryBox!.x)).toBeLessThanOrEqual(1)
  expect(Math.abs(summaryBox!.x - deliveryBox!.x)).toBeLessThanOrEqual(1)
  expect(Math.abs(deliveryBox!.x - evidenceBox!.x)).toBeLessThanOrEqual(1)
  const inputToSummary = summaryBox!.y - (inputBox!.y + inputBox!.height)
  const summaryToDelivery = deliveryBox!.y - (summaryBox!.y + summaryBox!.height)
  expect(Math.abs(inputToSummary - summaryToDelivery)).toBeLessThanOrEqual(1)

  await summaryTrigger.click()
  await waitForExpanded(summaryTrigger)
  const coverageTrigger = page.getByRole('button', { name: 'Coverage', exact: true })
  await coverageTrigger.click()
  await waitForExpanded(coverageTrigger)
  await expect(page.getByText('Examined', { exact: true })).toBeVisible()
  await expect(page.getByText('57', { exact: true })).toBeVisible()
  const itemsTrigger = page.getByRole('button', { name: 'Items', exact: true })
  await itemsTrigger.click()
  await waitForExpanded(itemsTrigger)
  await expect(page.getByRole('table').getByRole('row')).toHaveCount(11)
  const showMore = page.getByRole('button', { name: 'Show more (1 remaining)' })
  expect((await showMore.boundingBox())!.height).toBeGreaterThanOrEqual(28)
  await showMore.click()
  await expect(page.getByRole('table').getByRole('row')).toHaveCount(12)

  // Nested scalar labels and disclosure label text align on the same left edge.
  const [evidenceLabelBox, coverageTextBox] = await Promise.all([
    page.getByText('Evidence id', { exact: true }).boundingBox(),
    coverageTrigger.getByText('Coverage', { exact: true }).boundingBox(),
  ])
  expect(Math.abs(evidenceLabelBox!.x - coverageTextBox!.x)).toBeLessThanOrEqual(1)

  const expandedHeight = (await grow.boundingBox())!.height
  expect(expandedHeight).toBeGreaterThan(collapsedHeight + 100)

  // Collapsing a nested section releases GrowOnly so no empty gap remains.
  await summaryTrigger.click()
  await expect(page.getByText('Examined', { exact: true })).toHaveCount(0)
  await expect
    .poll(async () => (await grow.boundingBox())!.height)
    .toBeLessThanOrEqual(collapsedHeight + 4)

  // Input renders as a selectable tree in Tree mode, and header Tree | Raw switches both.
  await inputTrigger.click()
  await expect(page.getByText('Tool', { exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Arguments', exact: true }).click()
  const patternValue = page.getByText('limux', { exact: true })
  await expect(page.getByText('Pattern', { exact: true })).toBeVisible()
  await expect(patternValue).toBeVisible()
  expect(
    await patternValue.evaluate((el) => getComputedStyle(el).userSelect),
  ).toBe('text')

  await rawTab.click()
  await expect(rawTab).toHaveAttribute('aria-selected', 'true')
  await expect(page.locator('pre').filter({ hasText: '"pattern": "limux"' }))
    .toBeVisible()
  await expect(page.locator('pre').filter({ hasText: '"coverage"' })).toHaveCount(1)
  await expect(summaryTrigger).toHaveCount(0)
  await treeTab.click()
  await expect(treeTab).toHaveAttribute('aria-selected', 'true')
  await expect(page.locator('pre').filter({ hasText: '"coverage"' })).toHaveCount(0)
  await expect(summaryTrigger).toBeVisible()

  await expect(page.getByText('Long output', { exact: false })).toHaveCount(0)
  await page.getByRole('button', { name: 'Text output', exact: true }).click()
  await expect(page.getByText('Long output', { exact: false })).toBeVisible()
  const uri = 'https://never-fetch.invalid/evidence'
  await expect(page.getByText(uri, { exact: true })).toHaveCount(0)
  await evidenceTrigger.click()
  await expect(page.getByText(uri, { exact: true })).toBeVisible()
  await expect(page.getByRole('link', { name: uri })).toHaveCount(0)
  await expect(page.getByText('rea://evidence/unnamed', { exact: true })).toHaveCount(1)
  await expect(page.getByText(/Resource:|Read explicitly|Protocol metadata/)).toHaveCount(
    0,
  )
  await expect(page.getByRole('button', { name: 'Download resource link metadata' }))
    .toHaveCount(0)
  expect(resourceRequests).toEqual([])
})

test('tool errors render in a bottom ErrorBlock that expands in place without duplicating text', async ({ page }) => {
  await page.goto('/?fixture=mcp-protocol&view=tool&scenario=errors')

  const mcpTool = page.locator('[data-tool-call-id="mcp-is-error"]')
  await mcpTool.locator('[data-block-trigger]').click()
  const mcpError = mcpTool.locator('[data-slot="error-block"]')
  const mcpInput = mcpTool.getByRole('button', { name: 'Input', exact: true })
  await expect(mcpError).toContainText('The MCP server reported a tool error.')
  const [mcpInputBox, mcpErrorBox] = await Promise.all([
    mcpInput.boundingBox(),
    mcpError.boundingBox(),
  ])
  expect(mcpErrorBox!.y).toBeGreaterThan(mcpInputBox!.y + mcpInputBox!.height - 1)

  const rejectedTool = page.locator('[data-tool-call-id="tool-output-error"]')
  const rejectedGrow = page.getByTestId('grow-tool-output-error')
  const rejectedTrigger = rejectedTool.locator('[data-block-trigger]').first()
  await rejectedTrigger.click()
  await waitForExpanded(rejectedTrigger)
  await expect(rejectedTool.locator('pre.text-destructive')).toHaveCount(0)

  const errorBlock = rejectedTool.locator('[data-slot="error-block"]')
  const rejectedInput = rejectedTool.getByRole('button', { name: 'Input', exact: true })
  const [rejectedInputBox, collapsedBox, collapsedGrowBox] = await Promise.all([
    rejectedInput.boundingBox(),
    errorBlock.boundingBox(),
    rejectedGrow.boundingBox(),
  ])
  expect(collapsedBox!.y).toBeGreaterThan(
    rejectedInputBox!.y + rejectedInputBox!.height - 1,
  )

  const surface = errorBlock.locator('[data-slot="error-surface"]')
  const toggle = errorBlock.locator('[data-slot="error-toggle"]')
  const copyButton = errorBlock.getByRole('button', { name: 'Copy error' })
  await expect(toggle).toHaveAttribute('aria-expanded', 'false')
  await expect(errorBlock).toContainText('MCP arguments rejected')
  await expect(copyButton).toBeVisible()

  // Hover highlight hugs the entire error block with a brighter destructive tint.
  const restBg = await surface.evaluate(
    (el) => getComputedStyle(el).backgroundColor,
  )
  await toggle.hover()
  await expect
    .poll(() => surface.evaluate((el) => getComputedStyle(el).backgroundColor))
    .not.toBe(restBg)
  const [blockRect, surfaceRect] = await Promise.all([
    errorBlock.boundingBox(),
    surface.boundingBox(),
  ])
  expect(Math.abs(surfaceRect!.width - blockRect!.width)).toBeLessThanOrEqual(1)
  expect(Math.abs(surfaceRect!.height - blockRect!.height)).toBeLessThanOrEqual(1)

  // Clicking the copy button does not toggle expansion.
  await copyButton.click()
  await expect(toggle).toHaveAttribute('aria-expanded', 'false')

  // Expanding smoothly animates in place without duplicating text, keeping pointer cursor and non-selectable text.
  await toggle.click()
  await expect(toggle).toHaveAttribute('aria-expanded', 'true')
  const expandAnimations = await errorBlock.evaluate(
    (el) =>
      el.getAnimations({ subtree: true }).filter((a) => a.playState === 'running').length,
  )
  expect(expandAnimations).toBeGreaterThan(0)
  await expect
    .poll(() =>
      errorBlock.evaluate((el) =>
        el.getAnimations({ subtree: true }).filter((a) => a.playState === 'running')
          .length
      )
    )
    .toBe(0)
  expect((await errorBlock.boundingBox())!.height).toBeGreaterThan(
    collapsedBox!.height + 16,
  )
  const fullText = await errorBlock.innerText()
  expect(fullText.match(/MCP arguments rejected/g)).toHaveLength(1)
  expect(fullText).toContain('Second error line with diagnostic details')
  const styles = await toggle.evaluate((el) => {
    const text = el.querySelector('.select-none') as HTMLElement | null
    const chevron = el.querySelector('svg:last-of-type') as SVGElement | null
    return {
      toggleCursor: getComputedStyle(el).cursor,
      chevronCursor: chevron ? getComputedStyle(chevron).cursor : null,
      userSelect: text ? getComputedStyle(text).userSelect : null,
    }
  })
  expect(styles).toEqual({
    toggleCursor: 'pointer',
    chevronCursor: 'pointer',
    userSelect: 'none',
  })

  // Collapsing smoothly animates back and leaves no GrowOnly gap after settling.
  await toggle.click()
  await expect(toggle).toHaveAttribute('aria-expanded', 'false')
  await expect
    .poll(() =>
      errorBlock.evaluate((el) =>
        el.getAnimations({ subtree: true }).filter((a) => a.playState === 'running')
          .length
      )
    )
    .toBe(0)
  // Wait for GrowOnly's post-shrink rAF floor commit before measuring.
  await page.evaluate(
    () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))),
  )
  expect((await errorBlock.boundingBox())!.height).toBeLessThanOrEqual(
    collapsedBox!.height + 1,
  )
  expect((await rejectedGrow.boundingBox())!.height).toBeLessThanOrEqual(
    collapsedGrowBox!.height + 1,
  )
})

test('built-in activity shows files, inspected descriptions and search page counts', async ({ page }) => {
  let infoReads = 0
  await page.route('**/stored-info.json', async (route) => {
    infoReads++
    await route.fulfill({ json: '{"description":"Reads a workspace file."}' })
  })
  await page.route('**/stored-search.json',
    (route) => route.fulfill({ json: '{"servers":[{"name":"Local"}]}' }))

  await page.goto('/?fixture=mcp-protocol&view=tool&scenario=builtins')
  const runningCopy = page.locator('[data-tool-call-id="running-copy"]')
  await expect(runningCopy).toContainText('Copied')
  await expect(runningCopy).toContainText('notes.pdf')
  await expect(runningCopy).not.toContainText('session://draft.pdf')
  await runningCopy.locator('[data-block-trigger]').click()
  await expect(runningCopy.getByText('Source: notes.pdf', { exact: true }))
    .toBeVisible()
  await expect(
    runningCopy.getByText('Destination: session://draft.pdf', { exact: true }),
  ).toBeVisible()

  const copy = page.locator('[data-tool-call-id="copy"]')
  await expect(copy).toContainText('Copied')
  await expect(copy).toContainText('notes.pdf')
  await expect(copy).not.toContainText('session://attachments/notes (2).pdf')
  await copy.locator('[data-block-trigger]').click()
  const copySource = copy.getByText('Source: notes.pdf', { exact: true })
  const copyDestination = copy.getByText(
    'Destination: session://attachments/notes (2).pdf',
    { exact: true },
  )
  await expect(copySource).toBeVisible()
  await expect(copyDestination).toBeVisible()
  const [sourceBox, destinationBox] = await Promise.all([
    copySource.boundingBox(),
    copyDestination.boundingBox(),
  ])
  expect(destinationBox!.y).toBeGreaterThan(sourceBox!.y + sourceBox!.height - 1)
  const info = page.getByRole('button', { name: 'Inspected shell' })
  await expect(info).toHaveAttribute('aria-expanded', 'false')
  await expect(page.getByText('Runs a workspace command.')).toHaveCount(0)
  await info.click()
  await expect(page.getByText('Runs a workspace command.')).toBeVisible()
  await expect(page.getByText('inputSchema', { exact: false })).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Inspected list' })).not.toHaveAttribute(
    'aria-expanded',
  )
  expect(infoReads).toBe(0)
  await page.getByRole('button', { name: 'Inspected read_file' }).click()
  await expect(page.getByText('Reads a workspace file.')).toBeVisible()
  expect(infoReads).toBe(1)

  await expect(page.locator('[data-tool-call-id="empty"]')).toContainText(
    /Searched tools: missing\s*0 results/,
  )
  await expect(page.locator('[data-tool-call-id="page"]')).toContainText(
    /Searched tools: read\s*2 results/,
  )
  await expect(page.locator('[data-tool-call-id="definition"]')).toContainText(
    /Searched tools: read\s*1 result/,
  )
  await expect(page.locator('[data-tool-call-id="stored-search"]')).toContainText(
    /Searched tools: all servers\s*1 result/,
  )
})

test('switching a generic tool result back to Tree releases the taller Raw height', async ({ page }) => {
  await page.goto('/?fixture=mcp-protocol&view=tool&scenario=builtins')
  const row = page.getByTestId('grow-list')
  const header = row.getByRole('button', { name: 'Listed tools', exact: true })
  const tree = row.getByRole('tab', { name: 'Tree', exact: true })
  const raw = row.getByRole('tab', { name: 'Raw', exact: true })

  await header.click()
  await waitForExpanded(header)
  await expect(row.getByRole('table')).toBeVisible()
  const treeHeight = (await row.boundingBox())!.height

  await raw.click()
  await expect(raw).toHaveAttribute('aria-selected', 'true')
  await expect.poll(() => row.evaluate((el) => parseFloat(el.style.minHeight)))
    .toBeGreaterThan(treeHeight + 1)

  await tree.click()
  await expect(row.getByRole('table')).toBeVisible()
  await expect.poll(async () => (await row.boundingBox())!.height)
    .toBeLessThanOrEqual(treeHeight + 1)
})

test('explicit protocol output displays server instructions', async ({ page }) => {
  await page.goto('/?fixture=mcp-protocol&view=tool&tool=mcp_protocol&inline=1')
  await page.getByRole('button', { name: 'mcp_protocol', exact: true }).click()
  await expect(page.getByText('Fixture instructions')).toBeVisible()
})

test('protocol discovery is explicit, paginated, and prompt insertion requires a separate click', async ({ page }) => {
  await page.goto('/?fixture=mcp-protocol')
  await expect(
    page.getByRole('status', { name: 'Protocol requests' }),
  ).toHaveText('[]')
  await page.getByRole('button', { name: 'Check server' }).click()
  await expect(page.getByText('30 entries. Page 1.')).toBeVisible()
  await expect(
    page.getByRole('textbox', { name: 'Message composer' }),
  ).toHaveValue('')
  await page.getByRole('button', { name: 'Next', exact: true }).click()
  await expect(page.getByText('30 entries. Page 2.')).toBeVisible()
  await page
    .getByRole('button', { name: 'Select', exact: true })
    .first()
    .click()
  await expect(page.getByRole('textbox', { name: 'Prompt name' })).toHaveValue(
    'prompt-25',
  )
  await page.getByRole('button', { name: 'Check server' }).click()
  await expect(
    page.getByRole('textbox', { name: 'Message composer' }),
  ).toHaveValue('')
  await page.getByRole('button', { name: 'Insert prompt into message' }).click()
  expect(
    await page.getByRole('textbox', { name: 'Message composer' }).inputValue(),
  ).toContain('Analyze {{ literal }}')
})

test('resource templates select an explicit URI read without fetching links', async ({ page }) => {
  await page.goto('/?fixture=mcp-protocol')
  await page.getByRole('combobox', { name: 'MCP protocol operation' }).click()
  await page
    .getByRole('option', { name: 'List resource templates', exact: true })
    .click()
  await page.getByRole('button', { name: 'Check server' }).click()
  await page.getByRole('button', { name: 'Select', exact: true }).click()
  await page
    .getByRole('textbox', { name: 'Resource URI' })
    .fill('fixture://target/42')
  await page.getByRole('button', { name: 'Check server' }).click()
  await expect(
    page.getByText('Requested resource output', { exact: true }),
  ).toBeVisible()
  await expect(
    page.getByRole('status', { name: 'Protocol requests' }),
  ).toContainText('fixture://target/42')
})
