import { expect, test } from '@playwright/test'

test('edits a window of a long manuscript and merges a remote paragraph', async ({ page }) => {
  await page.goto('/?fixture=documents')
  await expect(page.locator('.ProseMirror')).toBeVisible()
  await page.getByText('Measure').click()
  const output = page.locator('output')
  await expect(output).toContainText('median')
  const result = JSON.parse(await output.innerText())
  console.log('Manuscript timings', result.median, result.p95)
  expect(result.first).toContain('xxxxxxxxx')
  expect(result.second).toBe('remote')
  expect(result.words).toBeGreaterThanOrEqual(100000)
})

test('keeps continuation anchored at a cursor between remote edits and checks Markdown fidelity', async ({ page }) => {
  await page.goto('/?fixture=documents')
  await expect(page.locator('.ProseMirror')).toBeVisible()
  await page.getByText('Verify').click()
  const output = page.locator('output')
  await expect(output).toContainText('inserted')
  const result = JSON.parse(await output.innerText())
  expect(result).toMatchObject({
    inserted: 'The last ferry',
    undone: 'MoreThe ferryEnd',
    rejected: true,
    valid: true,
  })
  expect(result.markdown).toContain('<custom-note>keep</custom-note>')
  expect(result.markdown).toContain('**Hello**')
  expect(result.markdown).toContain('# Chapter')
  expect(result.markdown).toContain('Mara')
})
