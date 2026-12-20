import { APP_ID } from '@cv/core/const'
import { expect, test } from '@playwright/test'
import { drag, folder, folderState, loadedPages, openSessionFolders, pageControl, pinFolder, sessionPage } from '~/tests/browser/session-folders-helpers'

test.beforeEach(async ({ page }) => openSessionFolders(page))

test('picker deselects, clears without opening, restores focus, and respects disabled state', async ({ page }) => {
  const picker = page.getByRole('combobox', {
    name: 'Session folder',
    exact: true,
  })
  await expect(picker).toHaveText('Portfolio / Design')
  await expect(
    page.getByRole('combobox', { name: 'Parent folder' }),
  ).toHaveText('Top level')
  await picker.click()
  await page
    .getByRole('option', { name: 'Portfolio / Design', exact: true })
    .click()
  await expect(page.getByTestId('selected-folder')).toHaveText('none')
  await expect(picker).toHaveText('No folder')
  await picker.click()
  await page
    .getByRole('option', { name: 'Portfolio / Design', exact: true })
    .click()
  await page.getByRole('button', { name: 'Clear session folder' }).click()
  await expect(picker).toBeFocused()
  await expect(picker).toHaveAttribute('aria-expanded', 'false')
  await expect(picker).toHaveText('No folder')
  await expect(
    page.getByRole('button', { name: 'Clear session folder' }),
  ).toHaveCount(0)
  await picker.click()
  await page.getByRole('option', { name: 'Portfolio', exact: true }).click()
  await page.getByRole('checkbox', { name: 'Disable picker' }).check()
  await expect(picker).toBeDisabled()
  await expect(
    page.getByRole('button', { name: 'Clear session folder' }),
  ).toBeDisabled()
})

test('folder buttons have independent focus and matching menus, and Compose targets the folder', async ({ page }) => {
  const header = folder(page, 'Portfolio')
  const compose = page.getByRole('button', { name: 'Compose in Portfolio' })
  const options = page.getByRole('button', { name: 'Options for Portfolio' })
  await compose.focus()
  await compose.hover()
  await expect(compose).toBeFocused()
  await expect(header).toHaveAttribute('aria-expanded', 'true')
  await header.click({ button: 'right' })
  const contextItems = await page.getByRole('menuitem').allTextContents()
  await expect(
    page.getByRole('menuitem', { name: 'Expand all', exact: true }),
  ).toHaveCount(0)
  await page.keyboard.press('Escape')
  await options.focus()
  await page.keyboard.press('Enter')
  await expect(page.getByRole('menu')).toBeVisible()
  expect(await page.getByRole('menuitem').allTextContents()).toEqual(
    contextItems,
  )
  await page.keyboard.press('Escape')
  await expect(options).toBeFocused()
  await expect(header).toHaveAttribute('aria-expanded', 'true')
  await compose.click()
  await expect(page).toHaveURL(/folder=a/)
  await expect(header).toHaveAttribute('aria-expanded', 'true')
})

test('pinned folders and sessions keep their original location and sessions stay in Recents', async ({ page }) => {
  await pinFolder(page, 'Portfolio')
  await pinFolder(page, 'Design')
  await expect(folder(page, 'Portfolio')).toHaveCount(1)
  await expect(folder(page, 'Design')).toHaveCount(1)
  await sessionPage(page, 'n')
    .getByRole('button', { name: 'Design chat', exact: false })
    .click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Pin', exact: true }).click()
  await expect(
    sessionPage(page, 'pinned').getByRole('button', {
      name: 'Design chat',
      exact: false,
    }),
  ).toHaveCount(1)
  await expect(
    sessionPage(page, 'n').getByText('Design chat', { exact: true }),
  ).toHaveCount(0)
  await folder(page, 'Portfolio').click()
  await expect(
    sessionPage(page, 'a').getByText('Portfolio chat', { exact: true }),
  ).toBeHidden()
  await expect(folder(page, 'Design')).toBeVisible()
  await folder(page, 'Pinned').click()
  await expect(folder(page, 'Portfolio')).toBeHidden()
  await expect(folder(page, 'Design')).toBeHidden()
  await expect(
    sessionPage(page, 'pinned').getByText('Design chat', { exact: true }),
  ).toBeHidden()
  await expect(
    sessionPage(page, 'recents').getByText('Design chat', { exact: true }),
  ).toBeVisible()
  await folder(page, 'Pinned').click()
  await page
    .locator(
      '[data-session-folder="pinned"] > [data-slot="collapsible-content"]',
    )
    .evaluate(async (element) => {
      await Promise.all(
        element.getAnimations().map((animation) => animation.finished),
      )
    })
  await folder(page, 'Design').click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Unpin', exact: true }).click()
  await expect(folder(page, 'Design')).toBeHidden()
  await folder(page, 'Portfolio').click()
  await expect(folder(page, 'Design')).toBeVisible()
  expect(
    (await folderState(page)).find((entry) => entry._id === 'n'),
  ).toMatchObject({ parentId: 'a', pinned: false })
})

test('folder drops pin without reparenting and moves preserve pins', async ({ page }) => {
  await drag(page, folder(page, 'Design'), folder(page, 'Pinned'))
  await expect
    .poll(
      async () => (await folderState(page)).find((entry) => entry._id === 'n')?.pinned,
    )
    .toBe(true)
  expect(
    (await folderState(page)).find((entry) => entry._id === 'n')?.parentId,
  ).toBe('a')
  await expect(folder(page, 'Design')).toHaveCount(1)
  await drag(page, folder(page, 'Design'), folder(page, 'Corvori'))
  await expect
    .poll(
      async () => (await folderState(page)).find((entry) => entry._id === 'n')?.parentId,
    )
    .toBe('b')
  expect(
    (await folderState(page)).find((entry) => entry._id === 'n')?.pinned,
  ).toBe(true)
})

test('dropping folder and Pinned rows into Recents clears their folder and pin', async ({ page }) => {
  const target = folder(page, 'Recents')
  await drag(
    page,
    sessionPage(page, 'a').getByRole('button', {
      name: 'Portfolio chat',
      exact: false,
    }),
    sessionPage(page, 'recents').getByText('Portfolio chat', { exact: true }),
  )
  await expect(
    sessionPage(page, 'a').getByText('Portfolio chat', { exact: true }),
  ).toHaveCount(0)
  const folderDesign = sessionPage(page, 'n').getByRole('button', {
    name: 'Design chat',
    exact: false,
  })
  await folderDesign.click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Pin', exact: true }).click()
  await expect(
    sessionPage(page, 'pinned').getByText('Design chat', { exact: true }),
  ).toBeVisible()
  await folder(page, 'Portfolio').click()
  const pinnedDesign = sessionPage(page, 'pinned').getByRole('button', {
    name: 'Design chat',
    exact: false,
  })
  // The header is still a drop target when Recents is collapsed.
  await target.click()
  await drag(page, pinnedDesign, target)
  await expect(
    sessionPage(page, 'pinned').getByText('Design chat', { exact: true }),
  ).toHaveCount(0)
  await folder(page, 'Portfolio').click()
  await expect(folderDesign).toHaveCount(0)
  await target.click()
  await expect(
    sessionPage(page, 'recents').getByText('Design chat'),
  ).toBeVisible()
  await page
    .getByRole('textbox', { name: 'Search sessions' })
    .fill('Portfolio chat')
  await expect(target).toHaveCount(0)
  await expect(page.getByText('Portfolio chat', { exact: true })).toHaveCount(1)
})

test('folder controls retain sibling collapse state and refresh pin actions after page updates', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.goto('/?fixture=session-folders&manySessions')
  await folder(page, 'Corvori').click()
  await expect.poll(async () => (await loadedPages(page)).b).toBeUndefined()
  await folder(page, 'Portfolio').click()
  await expect.poll(async () => (await loadedPages(page)).a).toBeUndefined()
  await folder(page, 'Portfolio').click()
  await expect.poll(async () => (await loadedPages(page)).a).toBe(4)
  await pageControl(page, 'a').click()
  await expect.poll(async () => (await loadedPages(page)).a).toBe(24)

  for (const pinned of [true, false, true, false]) {
    await page.getByRole('button', { name: 'Options for Portfolio' }).click()
    await page
      .getByRole('menuitem', { name: pinned ? 'Pin' : 'Unpin', exact: true })
      .click()
    await expect
      .poll(
        async () => (await folderState(page)).find((entry) => entry._id === 'a')?.pinned,
      )
      .toBe(pinned)
    await expect(folder(page, 'Corvori')).toHaveAttribute(
      'aria-expanded',
      'false',
    )
    await expect.poll(async () => (await loadedPages(page)).b).toBeUndefined()
  }

  await expect
    .poll(() =>
      page.evaluate(
        (appId) =>
          JSON.parse(
            localStorage.getItem(`${appId}-ui-settings:fixture-owner`)!,
          ).folderCollapse,
        APP_ID,
      )
    )
    .toMatchObject({ a: false, b: true })
})

test('narrow sidebar controls fit without overlapping', async ({ page }) => {
  await page.setViewportSize({ width: 260, height: 1000 })
  for (const dark of [false, true]) {
    if (dark) await page.getByRole('button', { name: 'Toggle theme' }).click()
    const header = folder(page, 'Portfolio')
    const options = page.getByRole('button', { name: 'Options for Portfolio' })
    const compose = page.getByRole('button', { name: 'Compose in Portfolio' })
    const collapse = page.getByRole('button', {
      name: 'Collapse Portfolio and subfolders',
      exact: true,
    })
    const boxes = await Promise.all([
      header.boundingBox(),
      compose.boundingBox(),
      collapse.boundingBox(),
      options.boundingBox(),
    ])
    const row = await header.evaluate((element) => {
      const { x, width } = element.parentElement!.getBoundingClientRect()
      const label = element.querySelector('span.truncate')!
      return { x, width, labelRight: label.getBoundingClientRect().right }
    })
    expect(boxes[0]!.x).toBe(row.x)
    expect(boxes[0]!.width).toBe(row.width)
    expect(row.labelRight).toBeLessThanOrEqual(boxes[1]!.x)
    expect(boxes[1]!.x + boxes[1]!.width).toBeLessThanOrEqual(boxes[2]!.x)
    expect(boxes[2]!.x + boxes[2]!.width).toBeLessThanOrEqual(boxes[3]!.x)
    expect(boxes[3]!.x + boxes[3]!.width).toBeLessThanOrEqual(260)
  }
})

test('Back and Forward restore both session visits and folder compose', async ({ page }) => {
  const recents = sessionPage(page, 'recents')
  await recents.getByRole('button', { name: 'Portfolio chat' }).click()
  await expect(page).toHaveURL(/id=s1$/)
  await recents.getByRole('button', { name: 'Design chat' }).click()
  await expect(page).toHaveURL(/id=s2$/)
  await recents.getByRole('button', { name: 'Design chat' }).click()
  await page.getByRole('button', { name: 'Compose in Portfolio' }).click()
  await expect(page).toHaveURL(/folder=a$/)

  await page.goBack()
  await expect(page).toHaveURL(/id=s2$/)
  await page.goBack()
  await expect(page).toHaveURL(/id=s1$/)
  await page.goForward()
  await expect(page).toHaveURL(/id=s2$/)
  await page.goForward()
  await expect(page).toHaveURL(/folder=a$/)
})

test('collapsing a folder keeps the active session visible for direct and nested chats', async ({ page }) => {
  const portfolioBranch = page.locator('[data-session-folder="a"]')
  const designBranch = page.locator('[data-session-folder="n"]')

  // Direct child active session stays visible while siblings collapse and query unmounts.
  await sessionPage(page, 'a')
    .getByRole('button', { name: 'Portfolio chat', exact: false })
    .click()
  await expect(page).toHaveURL(/id=s1$/)
  await folder(page, 'Portfolio').click()
  await expect(folder(page, 'Portfolio')).toHaveAttribute(
    'aria-expanded',
    'false',
  )
  await expect(
    portfolioBranch.getByRole('button', { name: 'Portfolio chat', exact: false }),
  ).toBeVisible()
  await expect(folder(page, 'Design')).toHaveCount(0)
  await expect.poll(async () => (await loadedPages(page)).a).toBeUndefined()

  // Expanding restores the full branch, and collapsing while viewing a nested chat
  // surfaces it directly under the collapsed parent at parent-level indentation.
  await folder(page, 'Portfolio').click()
  await expect(folder(page, 'Design')).toBeVisible()
  const nestedRow = designBranch.locator('[data-session-row="s2"]')
  await nestedRow.getByRole('button', { name: 'Design chat', exact: false }).click()
  await expect(page).toHaveURL(/id=s2$/)
  const nestedBox = (await nestedRow.boundingBox())!

  await folder(page, 'Portfolio').click()
  const surfacedRow = portfolioBranch.locator(
    '[data-surfaced-session="s2"] [data-session-row="s2"]',
  )
  await expect(surfacedRow).toBeVisible()
  await expect(folder(page, 'Design')).toHaveCount(0)
  await expect(
    portfolioBranch.getByRole('button', { name: 'Portfolio chat', exact: false }),
  ).toHaveCount(0)
  await expect.poll(async () => (await loadedPages(page)).a).toBeUndefined()
  await expect(sessionPage(page, 'a')).toHaveCount(0)
  const surfacedBox = (await surfacedRow.boundingBox())!
  expect(surfacedBox.x).toBeLessThan(nestedBox.x)

  // Switching to a chat in another folder keeps the collapsed folder semi-collapsed,
  // and its collapse-all button stays available to collapse it completely.
  await sessionPage(page, 'b')
    .getByRole('button', { name: 'Corvori chat', exact: false })
    .click()
  await expect(page).toHaveURL(/id=s3$/)
  await expect(surfacedRow).toBeVisible()
  await expect.poll(async () => (await loadedPages(page)).a).toBeUndefined()

  const collapsePortfolio = page.getByRole('button', {
    name: 'Collapse Portfolio and subfolders',
    exact: true,
  })
  await expect(collapsePortfolio).toBeVisible()
  await collapsePortfolio.click()
  await expect(surfacedRow).toHaveCount(0)
  await expect(collapsePortfolio).toHaveCount(0)
  await expect(folder(page, 'Portfolio')).toBeFocused()

  // Semi-collapsing while viewing the active chat also exposes collapse-all to hide it completely.
  await folder(page, 'Portfolio').click()
  await expect(folder(page, 'Design')).toBeVisible()
  await folder(page, 'Design').click()
  await designBranch
    .locator('[data-session-row="s2"]')
    .getByRole('button', { name: 'Design chat', exact: false })
    .click()
  await expect(page).toHaveURL(/id=s2$/)

  await folder(page, 'Portfolio').click()
  await expect(surfacedRow).toBeVisible()
  await expect(collapsePortfolio).toBeVisible()
  await collapsePortfolio.click()
  await expect(surfacedRow).toHaveCount(0)
  await expect(collapsePortfolio).toHaveCount(0)
  await expect(folder(page, 'Portfolio')).toBeFocused()

  // Reopening and re-collapsing via the header restores semi-collapse,
  // and top-level Collapse all folders collapses semi-collapsed folders too.
  await folder(page, 'Portfolio').click()
  await expect(folder(page, 'Design')).toHaveAttribute('aria-expanded', 'false')
  await folder(page, 'Portfolio').click()
  await expect(surfacedRow).toBeVisible()
  await folder(page, 'Corvori').click()
  await folder(page, 'Pinned').click()
  const collapseAll = page.getByRole('button', { name: 'Collapse all folders' })
  await expect(collapseAll).toBeVisible()
  await collapseAll.click()
  await expect(surfacedRow).toHaveCount(0)
  await expect(collapseAll).toHaveCount(0)
})
