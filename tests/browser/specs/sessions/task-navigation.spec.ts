import { expect, test } from '@playwright/test'
import { navigationTaskPath } from '~/tests/browser/fixtures/navigation-task'

const fixture = '?fixture=empty-chat&taskNavigation'

test('returns from a task run and restores an editor draft on Forward', async ({
  page,
}) => {
  await page.goto('/' + fixture)
  await page.getByRole('link', { name: 'Open tasks' }).click()
  await page.getByRole('link', { name: /Review inbox/ }).click()
  await expect(page).toHaveURL(navigationTaskPath)
  await page.getByRole('link', { name: 'Open session' }).click()
  await expect(page.getByLabel('Current session')).toHaveText('run-session')
  await page.goBack()
  await expect(page).toHaveURL(navigationTaskPath)

  await page.getByRole('button', { name: 'Edit task' }).click()
  const title = page.getByRole('textbox', { name: /Title/ })
  await title.fill('Unsaved title')
  await page.goBack()
  await expect(page).toHaveURL(navigationTaskPath)
  await page.goForward()
  await page.getByRole('button', { name: 'Restore', exact: true }).click()
  await expect(title).toHaveValue('Unsaved title')
  await page.getByRole('button', { name: 'Cancel', exact: true }).click()
  await page.getByRole('button', { name: 'Discard', exact: true }).click()
  await expect(page).toHaveURL(navigationTaskPath)
  await page.goBack()
  await expect(page).toHaveURL('/tasks')
})

test('replaces a directly opened task editor on Cancel', async ({ page }) => {
  await page.goto(navigationTaskPath + '/edit' + fixture)
  const length = await page.evaluate(() => history.length)
  await page.getByRole('button', { name: 'Cancel', exact: true }).click()
  await expect(page).toHaveURL(navigationTaskPath)
  expect(await page.evaluate(() => history.length)).toBe(length)
})

test('keeping dirty settings open preserves Back and Forward entries', async ({
  page,
}) => {
  await page.goto('/' + fixture)
  await page.getByRole('button', { name: 'Open settings' }).click()
  const settings = page.url()
  await page.getByRole('link', { name: 'Open tasks' }).click()
  await page.goBack()
  await expect(page).toHaveURL(settings)
  await page.getByRole('button', { name: 'Edit settings' }).click()

  await page.goBack()
  await page.getByRole('button', { name: 'Keep editing' }).click()
  await expect(page).toHaveURL(settings)
  await page.goForward()
  await page.getByRole('button', { name: 'Discard', exact: true }).click()
  await expect(page).toHaveURL('/tasks')
  await page.goBack()
  await expect(page).toHaveURL(settings)
  await page.goBack()
  await expect(page).toHaveURL('/' + fixture)
})

test('saving an edit returns to its task without duplicating the detail page', async ({
  page,
}) => {
  await page.goto('/' + fixture)
  await page.getByRole('link', { name: 'Open tasks' }).click()
  await page.getByRole('link', { name: /Review inbox/ }).click()
  await page.getByRole('button', { name: 'Edit task' }).click()
  await page.getByRole('textbox', { name: /Title/ }).fill('Updated task')
  await page.getByRole('button', { name: 'Save task' }).click()
  await expect(
    page.getByRole('heading', { name: 'Updated task' }),
  ).toBeVisible()
  await expect(page).toHaveURL(navigationTaskPath)
  await page.goBack()
  await expect(page).toHaveURL('/tasks')
})

test('saving a new task replaces its form entry', async ({ page }) => {
  await page.goto('/' + fixture)
  await page.getByRole('link', { name: 'Open tasks' }).click()
  await page.getByRole('button', { name: 'New task' }).click()
  await expect(page).toHaveURL('/tasks/new')
  await page.getByRole('combobox', { name: 'Agent' }).click()
  await page.getByRole('option', { name: 'Agent 0', exact: true }).click()
  await page.locator('[data-slot="editor"]').fill('Summarize my inbox')
  await page.getByRole('button', { name: 'Save task' }).click()
  await expect(page).toHaveURL(navigationTaskPath)
  await page.goBack()
  await expect(page).toHaveURL('/tasks')
  await page.goForward()
  await expect(page).toHaveURL(navigationTaskPath)
})
