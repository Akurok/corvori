import { expect, test } from '@playwright/test'

const fixture = '/?fixture=notes&id=notes&builtinWork&memoryTools'

test('memory changes stay collapsed and show the actual change when opened', async ({ page }) => {
  await page.goto(fixture)
  await page.locator('[data-slot="work-block"]').click()
  const added = page.getByRole('button', { name: 'Added memory', exact: true })
  await expect(added).toHaveAttribute('aria-expanded', 'false')
  await expect(page.getByText(/Prefers .* tea/)).toHaveCount(0)
  await added.click()
  await expect(page.getByText('Prefers green tea in the morning.')).toBeVisible()

  await page.getByRole('button', { name: 'Updated memory' }).click()
  const edit = page.locator('[data-tool-call-id="edit"]')
  await expect(edit.locator('del')).toHaveText('green')
  await expect(edit.locator('ins')).toHaveText('black')
  await page.getByRole('button', { name: 'Deleted memory' }).click()
  await expect(page.locator('[data-tool-call-id="delete"] del'))
    .toHaveText('Prefers black tea in the morning.')
  await expect(page.getByText(/private-memory-id/)).toHaveCount(0)

  const failed = page.locator('[data-tool-call-id="failed"]')
  await expect(failed).toContainText('failed')
  await failed.getByRole('button').click()
  await expect(failed).toContainText('Agent memory access is disabled')
  await expect(page.getByText('Searching memories…')).toBeVisible()
})

test('memory searches show the query and load ranked results only on expansion', async ({ page }) => {
  let loads = 0
  await page.route('**/fixture-search-output.json', route => {
    loads++
    return route.fulfill({
      json: [
        { id: 'a', text: 'Usually drinks tea.', revision: 1 },
        { id: 'b', text: 'Avoids coffee.', revision: 2 },
      ],
    })
  })
  await page.goto(fixture)
  await page.locator('[data-slot="work-block"]').click()
  const search = page.getByRole('button', { name: 'Searched memories · 2 results' })
  await expect(search).toHaveAttribute('aria-expanded', 'false')
  await expect(page.getByText('Morning drinks')).toHaveCount(0)
  expect(loads).toBe(0)
  await search.click()
  await expect(page.getByText('Morning drinks')).toBeVisible()
  const results = page.getByRole('list', { name: 'Memory results' })
  await expect(results.getByRole('listitem')).toHaveText([
    'Usually drinks tea.',
    'Avoids coffee.',
  ])
  expect(loads).toBe(1)
  await page.getByRole('button', { name: 'Searched memories · 1 result' }).click()
  await expect(page.locator('[data-tool-call-id="one"] li'))
    .toHaveText('Prefers black tea in the morning.')

  await page.getByRole('button', { name: 'Searched memories · No results' }).click()
  await expect(page.getByText('Weekend plans')).toBeVisible()
  await expect(page.locator('[data-tool-call-id="empty"] li')).toHaveCount(0)
})
