import { DEFAULT_TITLE_SYSTEM_PROMPT } from '@cv/core/title-generation'
import { expect, type Locator, type Page, test } from '@playwright/test'

async function openSavedModelEditor(page: Page) {
  await page.goto('/?fixture=provider-connections')
  await page.getByRole('button', { name: 'Cancel settings' }).click()
  await page.getByRole('button', { name: 'Expand Personal API' }).press('Enter')
  const model = page.getByRole('button', { name: /expand same model/i })
  await model.press('Enter')
  await expect(model).toHaveAttribute('aria-expanded', 'true')
  return page.getByRole('combobox', { name: 'Category', exact: true })
}

async function createCategory(page: Page, picker: Locator, name: string) {
  await picker.evaluate((element) => element.scrollIntoView({ block: 'center' }))
  await picker.click()
  const search = page.getByRole('combobox', { name: 'Search or create categories' })
  await expect(search).toBeFocused()
  await page.keyboard.insertText(name)
  await page.getByRole('button', { name: `Create ${name}`, exact: true }).click()
  await expect(picker).toHaveText(name)
  await expect(page.getByPlaceholder('Search or create categories…', { exact: true }))
    .toHaveCount(0)
}

async function saveSettings(page: Page) {
  await page.getByRole('button', { name: 'Save global settings' }).click()
  await expect(page.getByLabel('Settings draft dirty')).toHaveText('false')
}

test('model category creation and assignment follow the settings draft', async ({ page }) => {
  const category = await openSavedModelEditor(page)
  const discard = page.getByRole('button', { name: 'Cancel settings' })
  const dirty = page.getByLabel('Settings draft dirty')
  await expect(category).toHaveText('Uncategorized')
  await page.getByPlaceholder('e.g. model-id', { exact: true }).fill('draft-id')
  await createCategory(page, category, 'Daily work')
  await expect(dirty).toHaveText('true')
  await expect(page.getByLabel('Global saved value')).toBeEmpty()

  await discard.click()
  await expect(
    page.getByPlaceholder('e.g. model-id', { exact: true }),
  ).toHaveValue('same')
  await expect(category).toHaveText('Uncategorized')
  await createCategory(page, category, 'Daily work')
  await saveSettings(page)

  await expect(category).toHaveText('Daily work')
  await category.click()
  await page.getByRole('option', { name: 'Uncategorized', exact: true }).click()
  await expect(category).toHaveText('Uncategorized')
  await expect(dirty).toHaveText('true')
  await discard.click()
  await expect(category).toHaveText('Daily work')

  await category.click()
  await page.getByRole('option', { name: 'Uncategorized', exact: true }).click()
  await saveSettings(page)
  await category.click()
  await page.getByRole('option', { name: 'Daily work', exact: true }).click()
  await expect(category).toHaveText('Daily work')
  await expect(dirty).toHaveText('true')
  await discard.click()
  await expect(category).toHaveText('Uncategorized')
})

test('renames and deletes a model category without selecting its row', async ({ page }) => {
  const category = await openSavedModelEditor(page)
  await createCategory(page, category, 'Daily work')
  await saveSettings(page)

  await category.click()
  await expect(page.getByRole('combobox', { name: 'Search or create categories' }))
    .toBeFocused()
  const menu = page.getByRole('button', { name: 'Manage Daily work' })
  await page.keyboard.press('Tab')
  await expect(menu).toBeFocused()
  await page.keyboard.press('Enter')
  await page.getByRole('menuitem', { name: 'Rename category' }).press('Enter')
  const rename = page.getByRole('dialog', { name: 'Rename category' })
  const name = rename.getByRole('textbox', { name: 'New category name' })
  await expect(name).toHaveValue('Daily work')
  await name.fill('Projects')
  await name.press('Enter')
  await expect(category).toHaveText('Projects')
  await expect(category).toBeFocused()

  await category.click()
  await page.getByRole('button', { name: 'Manage Projects' }).click()
  await page.getByRole('menuitem', { name: 'Delete category' }).click()
  const remove = page.getByRole('dialog', { name: 'Delete category' })
  await expect(remove).toContainText('Its items will move to Uncategorized.')
  await remove.getByRole('button', { name: 'Cancel' }).click()
  await expect(page.locator('[data-slot=dialog-content]')).toHaveCount(0)
  await expect(category).toBeFocused()
  await expect(category).toHaveText('Projects')

  await category.click()
  await page.getByRole('button', { name: 'Manage Projects' }).click()
  await page.getByRole('menuitem', { name: 'Delete category' }).click()
  await remove.getByRole('button', { name: 'Delete category' }).click()
  await expect(category).toHaveText('Uncategorized')
  await category.click()
  await expect(page.getByRole('option', { name: 'Projects', exact: true })).toHaveCount(0)
})

test('category search offers creation beside partial matches and resets on reopen', async ({ page }) => {
  const category = await openSavedModelEditor(page)
  const search = page.getByRole('combobox', { name: 'Search or create categories' })
  await createCategory(page, category, 'Daily work')
  await saveSettings(page)
  await createCategory(page, category, 'Review')
  await saveSettings(page)
  await category.click()
  await expect(search).toBeFocused()
  await expect(page.getByRole('option', { name: 'Review', exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: /^Create / })).toBeHidden()
  await search.fill('missing')
  await expect(page.getByRole('option')).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Create missing', exact: true }))
    .toBeInViewport()
  await search.fill('dAily WORK')
  await expect(page.getByRole('button', { name: /^Create / })).toBeHidden()
  await search.fill('DAILY')
  await expect(page.getByRole('option', { name: 'Review', exact: true })).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Manage Review' })).toBeHidden()
  await expect(page.getByRole('button', { name: 'Manage Daily work' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Create DAILY', exact: true }))
    .toBeVisible()
  await search.press('Enter')
  await expect(category).toHaveText('Daily work')
  await category.click()
  await expect(search).toHaveValue('')
})

test('keeps the Create action visible and reachable while categories scroll', async ({ page }) => {
  const category = await openSavedModelEditor(page)
  for (const suffix of ['Daily', 'Review', 'Writing', 'Research', 'Drafts', 'Notes']) {
    await createCategory(page, category, `Work ${suffix}`)
    await saveSettings(page)
  }

  await category.click()
  await page.getByRole('combobox', { name: 'Search or create categories' }).fill('Work')
  const list = page.getByRole('listbox', { name: 'Categories' })
  const create = page.getByRole('button', { name: 'Create Work', exact: true })
  await expect(create).toBeInViewport()
  const scrolled = await list.evaluate((element) => {
    element.scrollTop = element.scrollHeight
    return element.scrollTop
  })
  expect(scrolled).toBeGreaterThan(0)
  await expect(create).toBeInViewport()
  await list.getByRole('button', { name: /^Manage Work / }).last().focus()
  await page.keyboard.press('Tab')
  await expect(create).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(category).toHaveText('Work')
  await expect(list).toBeHidden()
})

for (const titleModel of [false, true]) {
  test(`model search matches display names and ignores opaque references (title=${titleModel})`, async ({
    page,
  }) => {
    await page.goto('/?fixture=provider-connections')
    await page.getByText('Personal API', { exact: true }).click()
    await page
      .getByRole('button', { name: 'Enable New discovered model' })
      .click()
    await page.getByRole('button', { name: 'Save global settings' }).click()

    const picker = titleModel
      ? page.getByRole('combobox', { name: 'Title model' })
      : page.getByRole('combobox', { name: 'Composer model' })
    await picker.click()
    const search = page.getByPlaceholder('Search…', { exact: true })
    const same = page.getByRole('option', { name: 'Same model', exact: true })
    const discovered = page.getByRole('option', {
      name: 'New discovered model',
      exact: true,
    })

    await search.fill('DISCOVERED')
    await expect(discovered).toBeVisible()
    await expect(same).toHaveCount(0)
    await search.fill('Same model')
    await expect(same).toBeVisible()
    await expect(discovered).toHaveCount(0)
    await search.fill('personal')
    await expect(
      page.getByText('No models found.', { exact: true }),
    ).toBeVisible()
    await expect(page.getByRole('option')).toHaveCount(0)

    await search.clear()
    await expect(same).toBeVisible()
    await expect(discovered).toBeVisible()
    await search.fill('DISCOVERED')
    await search.press('Enter')
    await expect(picker).toHaveText('New discovered model')
    await expect(search).toBeHidden()
    if (!titleModel) {
      await expect(page.getByLabel('Selected reference')).toHaveText(
        'cv-model:personal:new',
      )
    }
    await picker.click()
    await expect(search).toHaveValue('')
    await expect(same).toBeVisible()
    await expect(discovered).toBeVisible()
  })
}

test('unchanged title prompts keep the settings draft clean', async ({
  page,
}) => {
  await page.goto('/?fixture=provider-connections')
  await page.getByRole('button', { name: 'Cancel settings' }).click()
  const changePrompt = page.getByRole('button', { name: 'Change prompt' })
  const dialog = page.getByRole('dialog', { name: 'Title prompt', exact: true })
  const editor = dialog.getByRole('textbox')
  const save = dialog.getByRole('button', { name: 'Save', exact: true })
  const reset = dialog.getByRole('button', { name: 'Reset', exact: true })
  const dirty = page.getByLabel('Settings draft dirty')

  await expect(dirty).toHaveText('false')
  await changePrompt.click()
  await expect(reset).toBeDisabled()
  await save.click()
  await expect(dirty).toHaveText('false')

  await changePrompt.click()
  await editor.fill('Temporary change')
  await expect(reset).toBeEnabled()
  await reset.click()
  await page
    .getByRole('alertdialog', { name: 'Reset title prompt?' })
    .getByRole('button', { name: 'Reset', exact: true })
    .click()
  await expect(reset).toBeDisabled()
  await save.click()
  await expect(dirty).toHaveText('false')

  await changePrompt.click()
  await editor.click()
  await editor.press('ControlOrMeta+End')
  await editor.press('!')
  await expect(reset).toBeEnabled()
  await editor.press('ControlOrMeta+z')
  await expect(reset).toBeDisabled()
  await save.click()
  await expect(dirty).toHaveText('false')

  await changePrompt.click()
  await editor.fill('Staged prompt')
  await save.click()
  await expect(dirty).toHaveText('true')
  await changePrompt.click()
  await reset.click()
  await page
    .getByRole('alertdialog', { name: 'Reset title prompt?' })
    .getByRole('button', { name: 'Reset', exact: true })
    .click()
  await save.click()
  await expect(dirty).toHaveText('false')
})

test('saving an unchanged custom title prompt preserves its text and other settings edits', async ({
  page,
}) => {
  await page.goto('/?fixture=provider-connections')
  const changePrompt = page.getByRole('button', { name: 'Change prompt' })
  const dialog = page.getByRole('dialog', { name: 'Title prompt', exact: true })
  const editor = dialog.getByRole('textbox')
  const save = dialog.getByRole('button', { name: 'Save', exact: true })
  const dirty = page.getByLabel('Settings draft dirty')
  const prompt = 'Title rules:\n\n1. Summarize the topic\n   in three words'

  await changePrompt.click()
  await editor.fill(prompt)
  await save.click()
  await expect(dirty).toHaveText('true')
  await page.getByRole('button', { name: 'Save global settings' }).click()
  await expect(page.getByLabel('Saved title prompt')).toHaveText(prompt)
  await page.getByRole('button', { name: 'Cancel settings' }).click()
  await expect(dirty).toHaveText('false')

  await changePrompt.click()
  await expect(dialog.getByRole('button', { name: 'Reset' })).toBeEnabled()
  await editor.click()
  await editor.press('ControlOrMeta+End')
  await editor.press('!')
  await editor.press('ControlOrMeta+z')
  await save.click()
  await expect(dirty).toHaveText('false')

  await page.getByRole('combobox', { name: 'Title model' }).click()
  await page.getByRole('option', { name: 'Same model', exact: true }).click()
  await expect(dirty).toHaveText('true')
  await changePrompt.click()
  await save.click()
  await expect(dirty).toHaveText('true')
  await page.getByRole('button', { name: 'Save global settings' }).click()
  await expect(page.getByLabel('Saved title prompt')).toHaveText(prompt)
})

test('title prompts can be edited, cancelled, saved, and reset to the default', async ({
  page,
}) => {
  await page.goto('/?fixture=provider-connections')
  const changePrompt = page.getByRole('button', {
    name: 'Change prompt',
    exact: true,
  })
  const dialog = page.getByRole('dialog', {
    name: 'Title prompt',
    exact: true,
  })
  const editor = dialog.getByRole('textbox')
  const save = dialog.getByRole('button', { name: 'Save', exact: true })
  const cancel = dialog.getByRole('button', { name: 'Cancel', exact: true })
  const reset = dialog.getByRole('button', { name: 'Reset', exact: true })
  const resetConfirmation = page.getByRole('alertdialog', {
    name: 'Reset title prompt?',
    exact: true,
  })

  await changePrompt.click()
  await expect(editor).toContainText(
    'Your task is to generate a concise title for a chat conversation.',
  )
  await expect(dialog.getByRole('textbox')).toHaveCount(1)
  await editor.fill('Discard this prompt')
  await cancel.click()
  await changePrompt.click()
  await expect(editor).toContainText('Return only the title.')

  await editor.fill('Return a short title in Italian.')
  await save.click()
  await expect(dialog).toHaveCount(0)
  await expect(page.getByLabel('Saved title prompt')).toHaveText('')
  await changePrompt.click()
  await expect(editor).toHaveText('Return a short title in Italian.')
  await cancel.click()
  await page.getByRole('button', { name: 'Save global settings' }).click()
  await expect(page.getByLabel('Saved title prompt')).toHaveText(
    'Return a short title in Italian.',
  )
  await page.getByRole('button', { name: 'Cancel settings' }).click()

  await changePrompt.click()
  await expect(editor).toHaveText('Return a short title in Italian.')
  await page.setViewportSize({ width: 390, height: 844 })
  await reset.click()
  await expect(resetConfirmation).toBeVisible()
  await resetConfirmation
    .getByRole('button', { name: 'Cancel', exact: true })
    .click()
  await expect(editor).toHaveText('Return a short title in Italian.')
  await reset.click()
  await resetConfirmation
    .getByRole('button', { name: 'Reset', exact: true })
    .click()
  await expect(editor).toContainText('Return only the title.')
  const resetBox = await reset.boundingBox()
  const cancelBox = await cancel.boundingBox()
  const saveBox = await save.boundingBox()
  const footerBox = await dialog
    .locator('[data-slot="dialog-footer"]')
    .boundingBox()
  expect(resetBox!.x + resetBox!.width).toBeLessThan(cancelBox!.x)
  expect(cancelBox!.x).toBeLessThan(saveBox!.x)
  expect(
    Math.abs(saveBox!.x + saveBox!.width - footerBox!.x - footerBox!.width),
  ).toBeLessThan(1)
  await cancel.click()
  await changePrompt.click()
  await expect(editor).toHaveText('Return a short title in Italian.')
  await reset.click()
  await resetConfirmation
    .getByRole('button', { name: 'Reset', exact: true })
    .click()
  await save.click()
  await expect(page.getByLabel('Settings draft dirty')).toHaveText('true')
  await page.getByRole('button', { name: 'Save global settings' }).click()
  await expect(page.getByLabel('Saved title prompt')).toHaveText(
    DEFAULT_TITLE_SYSTEM_PROMPT,
  )
})

test('title models support selection, deselection, and an explicit None option', async ({
  page,
}) => {
  await page.goto('/?fixture=provider-connections')
  const picker = page.getByRole('combobox', { name: 'Title model' })
  await expect(picker).toHaveText('None')
  await picker.click()
  await page.getByRole('option', { name: 'Same model', exact: true }).click()
  await expect(picker).toHaveText('Same model')
  await page.getByRole('button', { name: 'Save global settings' }).click()
  await expect(page.getByLabel('Saved title model')).toHaveText(
    'cv-model:personal:same',
  )

  await picker.click()
  await page.getByRole('option', { name: 'Same model', exact: true }).click()
  await expect(picker).toHaveText('None')
  await page.getByRole('button', { name: 'Save global settings' }).click()
  await expect(page.getByLabel('Saved title model')).toHaveText('None')
  await page.getByRole('button', { name: 'Cancel settings' }).click()
  await expect(picker).toHaveText('None')

  await picker.click()
  await page.getByRole('option', { name: 'Same model', exact: true }).click()
  await page.getByRole('button', { name: 'Save global settings' }).click()
  await expect(page.getByLabel('Saved title model')).toHaveText(
    'cv-model:personal:same',
  )
  await picker.click()
  await page.getByRole('option', { name: 'None', exact: true }).click()
  await expect(picker).toHaveText('None')
})

test('provider edits use global save and only manual refresh failures are displayed', async ({
  page,
}) => {
  await page.goto('/?fixture=provider-connections')
  await page.getByLabel('Unrelated setting').fill('Unsaved global edit')
  await page.getByText('Personal API', { exact: true }).click()
  await page
    .getByRole('button', { name: 'Enable New discovered model' })
    .click()
  await expect(page.getByLabel('Global saved value')).toHaveText('')
  await expect(
    page.getByRole('button', { name: 'Save connection', exact: true }),
  ).toHaveCount(0)
  await page.getByRole('button', { name: 'Simulate discovery failure' }).click()
  await expect(page.getByRole('alert')).toHaveCount(0)
  await page.getByRole('button', { name: 'Refresh models' }).click()
  await expect(page.getByRole('alert')).toContainText(
    'Cached models are preserved',
  )
  await page.getByRole('button', { name: 'Save global settings' }).click()
  await expect(page.getByLabel('Global saved value')).toHaveText(
    'Unsaved global edit',
  )
  await page.getByText('Select model…', { exact: true }).click()
  await page
    .getByRole('option', { name: 'New discovered model', exact: true })
    .click()
  await expect(page.getByLabel('Selected reference')).toHaveText(
    'cv-model:personal:new',
  )
})

test('global cancel discards new providers and unsaved edits', async ({
  page,
}) => {
  await page.goto('/?fixture=provider-connections')
  await page.getByRole('button', { name: 'Add connection' }).click()
  await page.getByPlaceholder('e.g. OpenAI').last().fill('Work API')
  await page.getByText('Select provider…', { exact: true }).click()
  await page.getByRole('option', { name: 'OpenAI', exact: true }).click()
  await expect(page.getByLabel('Saved connection count')).toHaveText('1')
  await page.getByRole('button', { name: 'Cancel settings' }).click()
  await expect(page.getByText('Work API', { exact: true })).toHaveCount(0)
  await expect(page.getByText('Personal API', { exact: true })).toBeVisible()
})

test('Other connections refresh and save with a custom discovery URL', async ({
  page,
}) => {
  await page.goto('/?fixture=provider-connections')
  await page.getByRole('button', { name: 'Add connection' }).click()
  const type = page.getByRole('combobox', { name: 'Provider type' })
  await type.click()
  await page.getByRole('option', { name: 'Other…' }).click()
  const name = page.getByRole('textbox', { name: 'Provider name' })
  await expect(name).toHaveAttribute('placeholder', 'OpenAI-compatible')
  const baseURL = page.getByPlaceholder('https://api.example.com/v1')
  const refresh = page.getByRole('button', { name: 'Refresh models' })
  await expect(refresh).toBeDisabled()
  const endpoint = 'https://opencode.ai/inference/openai/v1/chat/completions'
  await baseURL.fill(endpoint)
  const catalogURL = page.getByRole('textbox', { name: 'Model Discovery URL' })
  const catalog = 'https://opencode.ai/catalog'
  await catalogURL.fill(catalog)
  await refresh.click()
  const discovered = page.getByRole('button', {
    name: 'Enable New discovered model',
  })
  await expect(discovered).toBeVisible()
  const updatedCatalog = `${catalog}?scope=work`
  await catalogURL.fill(updatedCatalog)
  await expect(discovered).toBeHidden()
  await refresh.click()
  await discovered.click()
  await expect(name).toHaveAttribute('placeholder', 'opencode.ai')
  await name.fill('OpenCode Work')
  await page.getByRole('button', { name: 'Save global settings' }).click()
  await expect(page.getByLabel('Saved connection count')).toHaveText('2')
  await page.getByRole('button', { name: 'Cancel settings' }).click()

  const card = page.getByRole('button', { name: 'OpenCode Work' })
  await card.click()
  await expect(name).toBeHidden()
  await card.click()
  await expect(page.getByText('Provider name', { exact: true })).toHaveCount(1)
  await expect(name).toHaveValue('OpenCode Work')
  await expect(name).toBeEditable()
  await expect(type).toHaveText('Other…')
  await expect(type).toBeDisabled()
  await expect(baseURL).toHaveValue(endpoint)
  await expect(catalogURL).toHaveValue(updatedCatalog)
  await page
    .locator('[data-slot="help-label"]')
    .filter({ hasText: 'Base URL' })
    .getByRole('button', { name: 'More information' })
    .click()
  await expect(page.getByText(/Add '\/responses'/)).toBeVisible()
})

test('new ChatGPT connections expose sign-in before saving and stay expanded', async ({
  page,
}) => {
  await page.goto('/?fixture=provider-connections')
  await page.getByRole('button', { name: 'Add connection' }).click()
  await page.getByText('Select provider…', { exact: true }).click()
  await page.getByRole('option', { name: 'OpenAI', exact: true }).click()
  await page.getByText('API key', { exact: true }).first().click()
  await page
    .getByRole('option', { name: 'ChatGPT subscription', exact: true })
    .click()
  const signIn = page.getByRole('button', { name: 'Sign in', exact: true })
  await expect(signIn).toBeVisible()
  await expect(page.getByRole('alert')).toHaveCount(0)
  await signIn.click()
  await expect(page.getByLabel('Saved connection count')).toHaveText('2')
  await expect(
    page
      .getByRole('button', { name: 'Cancel sign-in', exact: true })
      .or(page.getByRole('button', { name: 'Disconnect', exact: true })),
  ).toBeVisible()
  await expect(page.getByPlaceholder('e.g. OpenAI')).toBeVisible()
  await page.getByRole('button', { name: 'Cancel settings' }).click()
  await expect(page.getByLabel('Saved connection count')).toHaveText('2')
  await expect(page.getByText('OpenAI', { exact: true }).first()).toBeVisible()
})

test('discovery search matches typos and ranks models by name or ID', async ({
  page,
}) => {
  await page.goto('/?fixture=provider-connections&discoverySearch')
  await page.getByText('Personal API', { exact: true }).click()
  const search = page.getByRole('searchbox', { name: 'Search discovered models' })
  const results = page.getByRole('button', { name: /^Enable / })
  await expect(results).toHaveText([
    'New discovered model',
    'Claude Sonnet 4.5',
    'Claude Sonnet 4.6',
  ])

  await search.fill('dscovered')
  await expect(results).toHaveText(['New discovered model'])
  await search.fill('claude sonnet 4.6')
  await expect(results).toHaveText(['Claude Sonnet 4.6', 'Claude Sonnet 4.5'])
  await search.fill('  ANTHROPIC/CLAUDE-SONNET-4-5  ')
  await expect(results.first()).toHaveText('Claude Sonnet 4.5')

  await search.fill('zzqq')
  await expect(results).toHaveCount(0)
  await expect(page.getByText('No matching models.')).toBeVisible()
  await search.clear()
  await expect(results.first()).toHaveText('New discovered model')
})

test('discovered rows show model IDs and display names are editable', async ({
  page,
}) => {
  await page.goto('/?fixture=provider-connections')
  await page.getByText('Personal API', { exact: true }).click()
  await page
    .getByRole('button', { name: 'Enable New discovered model' })
    .click()
  const row = page.getByRole('button', {
    name: 'Expand New discovered model new',
    exact: true,
  })
  await expect(row.getByText('new', { exact: true })).toBeVisible()
  await row.click()
  const field = page.getByPlaceholder('New discovered model')
  await expect(field).toHaveValue('New discovered model')
  await field.fill('My discovered model')
  await page.getByRole('button', { name: 'Refresh models' }).click()
  await expect(field).toHaveValue('My discovered model')
  const dimensions = await field.evaluate((input) => ({
    input: input.getBoundingClientRect().width,
    parent: input.parentElement!.getBoundingClientRect().width,
  }))
  expect(dimensions.parent - dimensions.input).toBeLessThan(2)
})

test('model token settings require a window and save with the model', async ({
  page,
}) => {
  await page.goto('/?fixture=provider-connections')
  await page.getByText('Personal API', { exact: true }).click()
  await page
    .getByRole('button', { name: 'Enable New discovered model' })
    .click()
  await page.getByText('New discovered model', { exact: true }).click()
  const window = page.getByRole('textbox', { name: 'Context window' })
  const trim = page.getByRole('switch', { name: 'Trim context' })
  const output = page.getByRole('spinbutton', { name: 'Output tokens' })
  await window.fill('')
  await expect(trim).toBeDisabled()
  await window.fill('64k')
  await output.fill('1024')
  await trim.click()
  await expect(trim).toBeChecked()
  await window.fill('-100')
  await expect(window).toHaveAttribute('aria-invalid', 'true')
  await expect(window).toHaveAccessibleDescription(
    'Enter a non-negative number.',
  )
  await expect(trim).toBeDisabled()
  await window.fill('-0.1')
  await expect(window).toHaveAttribute('aria-invalid', 'true')
  await window.fill('64k')
  await expect(window).toHaveAttribute('aria-invalid', 'false')
  await expect(trim).toBeEnabled()
  await expect(trim).toBeChecked()
  await page.getByRole('button', { name: 'Save global settings' }).click()
  await expect(page.getByLabel('Global saved value')).toHaveText(
    'Unrelated settings',
  )
  await page.getByRole('button', { name: 'Cancel settings' }).click()
  await page
    .getByRole('button', { name: 'Expand New discovered model' })
    .click()
  await expect(output).toHaveValue('1024')
  await expect(window).toHaveValue('64000')
  await expect(trim).toBeChecked()
})
