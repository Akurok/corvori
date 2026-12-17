import { expect, test } from '@playwright/test'

test('the composer displays model and reasoning locks independently', async ({ page }) => {
  await page.goto('/?fixture=provider-connections&agentOverrides')
  const agent = page.getByRole('button', { name: 'Select agent', exact: true })
  const models = page.getByRole('region', { name: 'Models', exact: true })
  const reasoning = page.getByRole('group', { name: 'Reasoning', exact: true })
  const selection = page.getByRole('group', { name: 'Current selection' })
  await agent.click()
  const binary = models.getByRole('button', { name: 'Binary model', exact: true })
  await expect(binary).toHaveAttribute('aria-current', 'true')
  await expect(binary).toBeDisabled()
  await expect(selection.getByTitle('Model (Overridden)', { exact: true })).toBeVisible()
  const off = reasoning.getByRole('button', { name: 'Off', exact: true })
  await expect(off).toBeDisabled()
  await expect(off).toHaveAttribute('aria-pressed', 'true')
  await expect(page.getByTitle('Reasoning (Overridden)', { exact: true })).toBeVisible()
  await expect(reasoning).toHaveAccessibleDescription('Overridden by agent')

  await page.getByRole('button', { name: 'Model only agent', exact: true }).click()
  await expect(agent).toContainText('Model only agent')
  await expect(selection).toContainText('Model only agent')
  const tiered = models.getByRole('button', { name: 'Tiered model', exact: true })
  await expect(tiered).toHaveAttribute('aria-current', 'true')
  await expect(tiered).toBeDisabled()
  await expect(reasoning.getByRole('button', { name: 'Low', exact: true })).toBeEnabled()

  await page.getByRole('button', { name: 'Inherited agent', exact: true }).click()
  await expect(agent).toContainText('Inherited agent')
  await expect(selection).toContainText('Inherited agent')
  const model = models.getByRole('button', { name: 'Same model', exact: true })
  await expect(model).toHaveAttribute('aria-current', 'true')
  await expect(model).toBeEnabled()
})

test('the agent editor uses model-specific reasoning and the parent shows the child’s locks', async ({ page }) => {
  await page.goto('/?fixture=provider-connections&agentOverrides')
  const model = page.getByLabel('Model override', { exact: true })
  const reasoning = page.getByLabel('Reasoning override', { exact: true })
  const modelLabel = page.getByText('Model (Override)', { exact: true })
  await expect(modelLabel).toBeVisible()
  await expect(reasoning).toHaveCount(0)
  await model.click()
  await page.getByRole('option', { name: 'Binary model' }).click()
  await expect(
    page.getByText('Reasoning (Override)', { exact: true }),
  ).toBeVisible()

  const modelBox = (await model.boundingBox())!
  const reasoningBox = (await reasoning.boundingBox())!
  const labelBox = (await modelLabel.boundingBox())!
  expect(modelBox.x).toBeGreaterThan(labelBox.x + labelBox.width)
  expect(
    Math.abs(modelBox.x + modelBox.width - reasoningBox.x - reasoningBox.width),
  ).toBeLessThan(2)

  await reasoning.click()
  await expect(
    page.getByRole('option', { name: 'On', exact: true }),
  ).toBeVisible()
  await page.getByRole('option', { name: 'Off', exact: true }).click()
  await expect(reasoning).toContainText('Off')
  await model.click()
  await page
    .getByRole('listbox', { name: 'Suggestions' })
    .getByRole('option', { name: 'Inherit', exact: true })
    .click()
  await expect(reasoning).toHaveCount(0)

  await page
    .getByRole('button', { name: 'Configure Pinned agent model and reasoning' })
    .click()
  const childModel = page.getByLabel('Subagent model')
  await expect(childModel).toContainText('Binary model')
  await expect(childModel).toBeDisabled()
  const childReasoning = page.getByLabel('Subagent reasoning')
  await expect(childReasoning).toContainText('Off')
  await expect(childReasoning).toBeDisabled()
})
