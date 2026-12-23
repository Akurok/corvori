import { expect, test } from '@playwright/test'

test('download is explicit and closing progress does not cancel setup', async ({ page }) => {
  await page.goto('/?fixture=memories')
  await expect(page.getByRole('switch')).toBeDisabled()
  await page.getByRole('button', { name: 'Download' }).click()
  const dialog = page.getByRole('dialog')
  await expect(dialog.getByText('All 9 saved memories', { exact: false })).toBeVisible()
  await dialog.getByRole('radio', { name: /IBM Granite/ }).click()
  await dialog.getByRole('button', { name: /^Download · \d+ MB$/ }).click()
  await expect(dialog.getByRole('progressbar')).toBeVisible()
  await dialog.getByRole('button', { name: 'Close', exact: true }).last().click()
  await page.getByRole('button', { name: 'View progress' }).click()
  await expect(dialog.getByText(/IBM Granite/)).toBeVisible()
  await dialog.getByRole('button', { name: 'Cancel setup' }).click()
  await expect(page.getByRole('button', { name: 'Download' })).toBeVisible()
})

test('only admins can disable embeddings or change the shared model', async ({ page }) => {
  await page.goto('/?fixture=memories&ready&member')
  await expect(page.getByText(/Harrier/)).toBeVisible()
  await expect(page.getByRole('button', { name: 'Change embedding model' })).toHaveCount(
    0,
  )
  await page.goto('/?fixture=memories&ready')
  await page.getByRole('button', { name: 'Change embedding model' }).click()
  await expect(page.getByRole('button', { name: 'Re-index memories' })).toBeVisible()
  await page.getByRole('button', { name: 'Cancel' }).click()
  const toggle = page.getByRole('switch', { name: /Enable embeddings/ })
  const change = page.getByRole('button', { name: 'Change embedding model' })
  await toggle.click()
  await page.getByRole('button', { name: 'Disable embeddings' }).click()
  await expect(toggle).not.toBeChecked()
  await expect(change).toBeDisabled()
  await expect(page.getByRole('switch', { name: /Automatic/ })).toBeDisabled()
  await toggle.click()
  await page.getByRole('button', { name: 'View progress' }).click()
  await page.evaluate(() => window.dispatchEvent(new Event('finish-embedding-setup')))
  await expect(page.getByRole('dialog')).toBeHidden()
  await expect(toggle).toBeChecked()
  await expect(change).toBeEnabled()
  await expect(page.getByText(/Harrier/)).toBeVisible()
})

test('bulk tool selection skips disabled memory tools', async ({ page }) => {
  await page.goto('/?fixture=tool-settings&disabled')
  await page.getByRole('checkbox', { name: 'All built-in tools', exact: true }).click()
  for (const name of [/Search memories/, /Update memory/]) {
    const checkbox = page.getByRole('checkbox', { name })
    await expect(checkbox).toBeDisabled()
    await expect(checkbox).not.toBeChecked()
  }
})
