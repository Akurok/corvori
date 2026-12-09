import { expect, test } from '@playwright/test'
import { json } from 'node:stream/consumers'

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
    await page.route('**/mcp-output.json', async (route) => {
      reads++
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
      page.getByRole('button', { name: /Download MCP result/ }),
    ).toHaveCount(0)
    expect(reads).toBe(0)
    await page
      .getByRole('button', { name: 'Load full output', exact: true })
      .click()
    await expect(
      page.getByText('Complete retained MCP output', { exact: true }),
    ).toBeVisible()
    await expect(page.getByText('Finding', { exact: true })).toBeVisible()
    await expect(page.getByText('42', { exact: true })).toBeVisible()
    await expect(
      page.getByRole('button', { name: 'Load full output', exact: true }),
    ).toHaveCount(0)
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
  await expect(page.getByText('Distinct server output')).toHaveCount(0)
  await header.press('Enter')

  await expect(page.getByText('Distinct server output')).toBeVisible()
  await expect(page.getByText('{"notice":"Distinct server JSON"}', { exact: true }))
    .toBeVisible()
  await expect(page.locator('pre').filter({ hasText: '"coverage"' })).toHaveCount(0)
  await expect(page.getByText('Examined', { exact: true })).toHaveCount(0)
  await page.getByText('Summary', { exact: true }).click()
  await page.getByText('Coverage', { exact: true }).click()
  await expect(page.getByText('Examined', { exact: true })).toBeVisible()
  await expect(page.getByText('57', { exact: true })).toBeVisible()
  await page.getByText('Items', { exact: true }).click()
  await expect(page.getByRole('table').getByRole('row')).toHaveCount(11)
  await page.getByRole('button', { name: 'Show more (1 remaining)' }).click()
  await expect(page.getByRole('table').getByRole('row')).toHaveCount(12)
  await page.getByText('Raw JSON', { exact: true }).click()
  await expect(page.locator('pre').filter({ hasText: '"coverage"' })).toHaveCount(1)
  await page.getByText('Input', { exact: true }).click()
  await expect(page.locator('pre').filter({ hasText: '"pattern": "limux"' }))
    .toBeVisible()

  await expect(page.getByText('Long output', { exact: false })).toHaveCount(0)
  await page.getByText('Text output', { exact: true }).click()
  await expect(page.getByText('Long output', { exact: false })).toBeVisible()
  const uri = 'https://never-fetch.invalid/evidence'
  await expect(page.getByText(uri, { exact: true })).toHaveCount(0)
  await page.getByText('complete-evidence', { exact: true }).click()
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

test('built-in activity shows files, inspected descriptions and search page counts', async ({ page }) => {
  let infoReads = 0
  await page.route('**/stored-info.json', async (route) => {
    infoReads++
    await route.fulfill({ json: '{"description":"Reads a workspace file."}' })
  })
  await page.route('**/stored-search.json',
    (route) => route.fulfill({ json: '{"servers":[{"name":"Local"}]}' }))

  await page.goto('/?fixture=mcp-protocol&view=tool&scenario=builtins')
  await expect(page.locator('[data-tool-call-id="running-copy"]')).toContainText(
    'session://draft.pdf',
  )
  await expect(page.locator('[data-tool-call-id="copy"]')).toContainText(
    'session://attachments/notes (2).pdf',
  )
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
