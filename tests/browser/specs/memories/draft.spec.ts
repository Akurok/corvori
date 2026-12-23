import { expect, type Page, test } from '@playwright/test'

const url = '/?fixture=memories&ready&view=agent:memories'

function writes(page: Page) {
  return page.evaluate(() => JSON.parse(sessionStorage.getItem('writes') ?? '[]'))
}

test('memory rows stay in the agent settings draft until Apply or Save', async ({ page }) => {
  await page.goto(url)
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  const row = (text: string) => page.getByRole('listitem').filter({ hasText: text })
  await expect(row('Tea')).toBeVisible()

  await row('Tea').getByLabel('Edit memory').click()
  await page.getByLabel('Edit memory text').fill('Coffee')
  await button('Save memory').click()
  await row('Cycling').getByLabel('Delete memory').click()
  await page.getByLabel('New memory').fill('Gardening')
  await button('Add memory').click()
  await page.getByRole('tab', { name: 'Tools', exact: true }).click()
  await page.getByRole('tab', { name: 'Memories' }).click()
  await expect(row('Gardening')).toBeVisible()
  await expect(row('Coffee')).toBeVisible()
  await expect(row('Cycling')).toHaveCount(0)
  await page.getByRole('searchbox').press('Enter')
  await expect(button('Apply')).toBeEnabled()
  expect(await writes(page)).toEqual([])

  await button('Apply').click()
  await expect(button('Apply')).toHaveCount(0)
  await expect(row('Gardening')).toHaveCount(1)
  await expect(row('Coffee')).toBeVisible()
  expect(await writes(page)).toEqual([{
    name: 'memories:applyChanges',
    args: {
      agentId: 'agent',
      changes: [
        { kind: 'edit', id: 'one', revision: 1, text: 'Coffee' },
        { kind: 'delete', id: 'two', revision: 3 },
        { kind: 'add', text: 'Gardening' },
      ],
    },
  }])

  await row('Coffee').getByLabel('Delete memory').click()
  await button('Save').click()
  await expect(page.getByRole('dialog')).toBeHidden()
  expect(await writes(page)).toHaveLength(2)
  expect((await writes(page))[1].args.changes).toEqual([{
    kind: 'delete',
    id: 'one',
    revision: 2,
  }])
})

test('discarding the agent draft cancels a deletion from semantic results', async ({ page }) => {
  await page.goto(url)
  await page.getByRole('tab', { name: 'Semantic' }).click()
  await page.getByRole('searchbox').fill('drink')
  await page.getByRole('searchbox').press('Enter')
  await page.getByRole('listitem').filter({ hasText: 'Tea' }).getByLabel('Delete memory')
    .click()
  await page.getByRole('tab', { name: 'Keyword' }).click()
  await expect(page.getByText('Tea', { exact: true })).toHaveCount(0)
  await page.getByRole('button', { name: 'Cancel', exact: true }).click()
  await page.getByRole('button', { name: 'Discard', exact: true }).click()
  await expect(page.getByRole('dialog')).toBeHidden()
  expect(await writes(page)).toEqual([])
  await page.goBack()
  await expect(page.getByText('Tea', { exact: true })).toBeVisible()
})

test('a recovered memory draft can be reverted without saving', async ({ page }) => {
  await page.goto(url)
  await page.getByLabel('New memory').fill('Piano lessons')
  await page.getByRole('button', { name: 'Add memory' }).click()
  await expect.poll(() =>
    page.evaluate(() =>
      Object.values(localStorage).some(value => value.includes('Piano lessons'))
    )
  ).toBe(true)
  await page.reload()
  const restore = page.getByRole('button', { name: 'Restore', exact: true })
  await expect(restore).toBeVisible()
  await restore.click()
  await expect(page.getByRole('button', { name: 'Apply' })).toBeVisible()
  const row = page.getByRole('listitem').filter({ hasText: 'Piano lessons' })
  await row.getByLabel('Delete memory').click()
  await expect(page.getByRole('button', { name: 'Apply' })).toBeHidden()
  expect(await writes(page)).toEqual([])
})
