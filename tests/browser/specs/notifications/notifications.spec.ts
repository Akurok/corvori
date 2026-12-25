import { expect, type Locator, test } from '@playwright/test'

test.beforeEach(async ({ page }) => {
  await page.goto('/?fixture=notifications&id=other-chat')
})

function approvalURL(sessionId: string, call = 0) {
  const params = new URLSearchParams({
    id: sessionId,
    approval: JSON.stringify([`call_${call}`, `approval_${call}`]),
  })
  return '/?' + params
}

test('Review opens the exact approval and leaves it pending', async ({ page }) => {
  await page.getByRole('button', { name: 'Notify shell', exact: true }).click()
  const toast = page.locator('[data-sonner-toast]')
  await expect(toast).toContainText('Ada needs your approval')
  await expect(toast).toContainText('Start the local sidecar test server')
  await expect(toast).not.toContainText('Run outside the sandbox')
  await expect(toast).not.toContainText('Lifecycle regression tests')
  await expect(toast.getByRole('button', { name: 'Allow once' })).toHaveCount(0)
  await expect(toast.getByRole('button').last()).toHaveText('Review')
  await toast.getByRole('button', { name: 'Review', exact: true }).click()
  await expect(page).toHaveURL(approvalURL('approval-chat'))
  await expect(toast).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Notifications, 1 unread' }))
    .toBeVisible()
})

test('message previews render compact Markdown above their actions', async ({ page }) => {
  await page.getByRole('button', { name: 'Notify Markdown', exact: true }).click()
  const toast = page.locator('[data-sonner-toast]')
  await expect(toast.getByRole('heading', { name: 'A draft' })).toBeVisible()
  await expect(toast.locator('em')).toHaveText('An introduction…')
  await expect(toast.getByRole('separator')).toHaveCount(0)
  const prologue = toast.getByRole('heading', { name: 'Prologue' })
  await expect(prologue).toBeInViewport()
  const primary = toast.getByRole('button').last()
  await expect(primary).toHaveText('Show')
  await toast.getByRole('button', { name: 'Dismiss', exact: true }).click()
  await expect(toast).toHaveCount(0)
})

test('desktop banners open review and only handle actions for the current account', async ({ page }) => {
  await page.addInitScript(() => {
    const captures: Array<{
      title: string
      data: { userId: string; notificationId: string; sessionId: string }
      body: string
      actions: unknown[]
      tag: string
      closed?: boolean
    }> = []
    Object.defineProperty(window, 'desktopNotifications', { value: captures })
    Object.defineProperty(document, 'hasFocus', { value: () => false })
    Object.defineProperty(window, 'Notification', {
      value: class {
        static permission = 'granted'
        static maxActions = 2
      },
    })
    const worker = new EventTarget()
    const registration = {
      showNotification: async (
        title: string,
        options: Omit<(typeof captures)[number], 'title'>,
      ) => {
        captures.push({ ...options, title })
      },
      getNotifications: async () =>
        captures.map((options) => ({
          ...options,
          close: () => {
            options.closed = true
          },
        })),
    }
    Object.assign(worker, {
      register: async () => registration,
      getRegistration: async () => registration,
      controller: { postMessage: () => undefined },
    })
    Object.defineProperty(navigator, 'serviceWorker', { value: worker })
  })
  await page.goto('/?fixture=notifications&id=other-chat')
  await page.getByRole('button', { name: 'Notify shell', exact: true }).click()
  await expect
    .poll(() =>
      page.evaluate(() => Reflect.get(window, 'desktopNotifications')),
    )
    .toMatchObject([
      {
        title: 'Corvori · Ada needs your approval',
        body: 'Start the local sidecar test server',
        requireInteraction: true,
        actions: [],
      },
    ])
  await page.evaluate(() => {
    const captures = Reflect.get(window, 'desktopNotifications')
    const foreign = {
      ...captures[0],
      data: {
        ...captures[0].data,
        userId: 'other',
        sessionId: 'foreign-chat',
        approvalTarget: undefined,
      },
    }
    captures.push(foreign)
    navigator.serviceWorker.dispatchEvent(
      new MessageEvent('message', {
        data: {
          type: 'corvori:notification-action',
          action: 'show',
          ...foreign.data,
          requestId: 'other-account-click',
        },
      }),
    )
  })
  await page.evaluate(() => {
    const captures = Reflect.get(window, 'desktopNotifications')
    navigator.serviceWorker.dispatchEvent(
      new MessageEvent('message', {
        data: {
          type: 'corvori:notification-action',
          action: 'show',
          ...captures[0].data,
          requestId: 'desktop-show',
        },
      }),
    )
  })
  await expect(page).toHaveURL(approvalURL('approval-chat'))
  await page.goBack()
  await expect(page).toHaveURL('/?fixture=notifications&id=other-chat')
  await page.goForward()
  await expect(page).toHaveURL(approvalURL('approval-chat'))
  await expect(page.getByRole('button', { name: 'Notifications, 1 unread' }))
    .toBeVisible()
  await page.getByRole('button', { name: 'Resolve elsewhere' }).click()
  await expect
    .poll(() =>
      page.evaluate(() => Reflect.get(window, 'desktopNotifications')[0]?.closed)
    )
    .toBe(true)
  expect(
    await page.evaluate(() => Reflect.get(window, 'desktopNotifications')[1]?.closed),
  ).toBeUndefined()
})

test('inbox falls back to the agent name and opens the sub-agent approval', async ({ page }) => {
  await page.getByRole('button', { name: 'Notify file', exact: true }).click()
  await page.getByRole('button', { name: /Notifications/ }).click()
  const inbox = page.getByRole('tabpanel', { name: 'Unread', exact: true })
  await expect(inbox.getByText('Ada needs your approval')).toBeVisible()
  await expect(inbox.getByText('../shared/server.ts')).toHaveCount(0)
  await inbox.getByRole('button', { name: /Review approval from Ada/ }).click()
  await expect(page).toHaveURL(approvalURL('approval-child'))
  await expect(page.locator('[data-sonner-toast]')).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Notifications, 1 unread' }))
    .toBeVisible()
})

test('an approval resolved elsewhere closes its toast', async ({ page }) => {
  await page.getByRole('button', { name: 'Notify shell', exact: true }).click()
  const toast = page
    .locator('[data-sonner-toast]')
    .filter({ hasText: 'Start the local sidecar test server' })
  await expect(toast).toBeVisible()
  await page.getByRole('button', { name: 'Resolve elsewhere' }).click()
  await expect(toast).not.toBeVisible()
})

test('persistent stack preserves all approvals in the inbox after minimizing', async ({
  page,
}) => {
  const notify = page.getByRole('button', {
    name: 'Notify shell',
    exact: true,
  })
  for (let index = 0; index < 4; index++) {
    await notify.click()
  }
  await expect(
    page.getByRole('button', { name: 'Notifications, 4 unread' }),
  ).toBeVisible()
  await expect(page.locator('[data-sonner-toast]')).toHaveCount(3)
  await page.clock.install()
  await page.clock.fastForward(30_000)
  await expect(page.locator('[data-sonner-toast]')).toHaveCount(3)
  await page
    .locator('[data-sonner-toast][data-front=true]')
    .getByRole('button', { name: 'Minimize', exact: true })
    .click()
  await expect(page.locator('[data-sonner-toast]')).toHaveCount(0)

  await page.getByRole('button', { name: 'Notifications, 4 unread' }).click()
  const inbox = page.getByRole('tabpanel', { name: 'Unread', exact: true })
  await expect(inbox.getByRole('button', { name: /Review approval from Ada/ }))
    .toHaveCount(4)
  await expect(page).toHaveURL(/id=other-chat/)
})

test('new requests surface while minimized requests stay in the inbox across reloads', async ({
  page,
}) => {
  await page.getByRole('button', { name: 'Notify shell', exact: true }).click()
  await page
    .locator('[data-sonner-toast][data-front=true]')
    .getByRole('button', { name: 'Minimize', exact: true })
    .click()
  await expect(page.locator('[data-sonner-toast]')).toHaveCount(0)
  await page.reload()
  await expect(
    page.getByRole('button', { name: 'Notifications, 1 unread', exact: true }),
  ).toBeVisible()
  await expect(page.locator('[data-sonner-toast]')).toHaveCount(0)
  await page.getByRole('button', { name: 'Notify file', exact: true }).click()
  await expect(page.locator('[data-sonner-toast]')).toHaveCount(1)
  await expect(
    page.locator('[data-sonner-toast][data-front=true]'),
  ).toContainText('Ada needs your approval')
  await page.reload()
  await expect(page.locator('[data-sonner-toast]')).toHaveCount(1)
  await expect(page.locator('[data-sonner-toast]')).toContainText(
    'Ada needs your approval',
  )
  await page
    .getByRole('button', { name: 'Notify question', exact: true })
    .click()
  await expect(
    page.locator('[data-sonner-toast][data-front=true]'),
  ).toContainText('Which deployment target?')
  await expect(page.locator('[data-sonner-toast]')).toHaveCount(2)
  await page
    .getByRole('button', { name: 'Notifications, 3 unread', exact: true })
    .click()
  const entries = page
    .getByRole('tabpanel', { name: 'Unread', exact: true })
    .locator('[data-notification-id]')
  await expect(entries).toHaveCount(3)
  await expect(entries.nth(0)).toContainText(
    'Start the local sidecar test server',
  )
  await expect(entries.nth(1)).toContainText('Ada needs your approval')
  await expect(entries.nth(2)).toContainText('Which deployment target?')
})

test('opening a question keeps it pending and expiry needs explicit acknowledgement', async ({
  page,
}) => {
  await page
    .getByRole('button', { name: 'Notify question', exact: true })
    .click()
  const card = page.locator('[data-sonner-toast][data-front=true]')
  await expect(card.getByRole('button').last()).toHaveText('Open chat')
  await card.getByRole('button', { name: 'Open chat', exact: true }).click()
  await expect(page).toHaveURL(/id=approval-chat/)
  await expect(card).not.toBeVisible()
  await expect(
    page.getByRole('button', { name: 'Notifications, 1 unread', exact: true }),
  ).toBeVisible()
  await page
    .getByRole('button', { name: 'Expire requests', exact: true })
    .click()
  await expect(card).not.toBeVisible()
  await page
    .getByRole('button', { name: 'Notifications, 1 unread', exact: true })
    .click()
  const inbox = page.getByRole('tabpanel', { name: 'Unread', exact: true })
  await expect(inbox.getByText('Expired', { exact: true })).toBeVisible()
  await expect(
    inbox.getByRole('button', { name: 'Mark all as read', exact: true }),
  ).toBeDisabled()
  await inbox
    .getByRole('button', { name: 'Acknowledge expired request', exact: true })
    .click()
  await expect(
    inbox.getByText('No unread notifications', { exact: true }),
  ).toBeVisible()
})

async function collectNotificationIds(inbox: Locator) {
  const ids = new Set<string>()
  let top = 0

  while (true) {
    const snapshot = await inbox.evaluate(async (root, scrollTop) => {
      const list = Array.from(root.querySelectorAll<HTMLElement>('div')).find(
        (element) => element.scrollHeight > element.clientHeight,
      )
      if (list) {
        list.scrollTop = scrollTop
        await new Promise((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(resolve)),
        )
      }
      return {
        ids: Array.from(
          root.querySelectorAll<HTMLElement>('[data-notification-id]'),
          (element) => element.dataset.notificationId!,
        ),
        scrollTop: list?.scrollTop ?? 0,
        clientHeight: list?.clientHeight ?? 0,
        scrollHeight: list?.scrollHeight ?? 0,
      }
    }, top)
    for (const id of snapshot.ids) ids.add(id)
    if (snapshot.scrollTop + snapshot.clientHeight >= snapshot.scrollHeight - 1) {
      return ids
    }
    top = snapshot.scrollTop + Math.max(100, snapshot.clientHeight - 40)
  }
}

test('pending requests remain available beyond the first inbox page', async ({
  page,
}) => {
  await page.getByRole('button', { name: 'Notify thirty', exact: true }).click()
  await page
    .getByRole('button', { name: 'Notifications, 30 unread', exact: true })
    .click()
  const inbox = page.getByRole('tabpanel', { name: 'Unread', exact: true })
  await expect(inbox.locator('[data-notification-id]').first()).toBeVisible()
  expect(await inbox.locator('[data-notification-id]').count()).toBeLessThan(25)
  const firstPage = await collectNotificationIds(inbox)
  expect(firstPage.size).toBe(25)
  const loadMore = inbox.getByRole('button', { name: 'Load more', exact: true })
  await expect(loadMore).toBeVisible()
  await loadMore.click()
  await expect(loadMore).toHaveCount(0)
  const allPages = await collectNotificationIds(inbox)
  expect(allPages.size).toBe(30)
})

test('the queue transfers between tabs and survives the presenting tab closing', async ({
  page,
  context,
}) => {
  await page.getByRole('button', { name: 'Notify shell', exact: true }).click()
  await expect(page.locator('[data-sonner-toast]')).toHaveCount(1)
  const other = await context.newPage()
  await other.goto('/?fixture=notifications&id=other-chat')
  await other.bringToFront()
  await expect(other.locator('[data-sonner-toast]')).toHaveCount(1)
  await expect(page.locator('[data-sonner-toast]')).toHaveCount(0)
  await other.close()
  await page.bringToFront()
  await expect(page.locator('[data-sonner-toast]')).toHaveCount(1)
})

test('notification settings disable all desktop delivery and persist across reload', async ({
  page,
}) => {
  await page.addInitScript(() => {
    const captures: unknown[] = []
    Reflect.set(window, 'desktopNotifications', captures)
    Object.defineProperty(window, 'Notification', {
      value: class {
        static permission = 'granted'
        static requestPermission = async () => 'granted'
        static maxActions = 2
      },
    })
    const worker = new EventTarget()
    const registration = {
      showNotification: async (_title: string, options: unknown) =>
        captures.push(options),
      getNotifications: async () => [],
    }
    Object.assign(worker, {
      register: async () => registration,
      getRegistration: async () => registration,
      controller: { postMessage: () => undefined },
    })
    Object.defineProperty(navigator, 'serviceWorker', { value: worker })
  })
  await page.reload()
  await page.getByRole('button', { name: 'Notifications', exact: true }).click()
  await page
    .getByRole('button', { name: 'Notification settings', exact: true })
    .click()
  const toggle = page.getByRole('switch', {
    name: 'Enable desktop notifications',
    exact: true,
  })
  await expect(toggle).toBeChecked()
  await toggle.click()
  await expect(toggle).not.toBeChecked()
  await page.reload()
  await page.getByRole('button', { name: 'Notifications', exact: true }).click()
  await page
    .getByRole('button', { name: 'Notification settings', exact: true })
    .click()
  await expect(toggle).not.toBeChecked()
  await page.keyboard.press('Escape')
  await page.keyboard.press('Escape')
  await page.evaluate(() =>
    Object.defineProperty(document, 'hasFocus', {
      value: () => false,
      configurable: true,
    }),
  )
  await page.getByRole('button', { name: 'Notify shell', exact: true }).click()
  await page.getByRole('button', { name: 'Notify file', exact: true }).click()
  await expect(
    page.getByRole('button', { name: 'Notifications, 2 unread', exact: true }),
  ).toBeVisible()
  await page.waitForTimeout(500)
  expect(
    await page.evaluate(() => Reflect.get(window, 'desktopNotifications')),
  ).toEqual([])
  await page.evaluate(() =>
    Object.defineProperty(document, 'hasFocus', {
      value: () => true,
      configurable: true,
    }),
  )
  await page
    .getByRole('button', { name: 'Notifications, 2 unread', exact: true })
    .click()
  await page
    .getByRole('button', { name: 'Notification settings', exact: true })
    .click()
  await toggle.click()
  await expect(toggle).toBeChecked()
  await page.keyboard.press('Escape')
  await page.keyboard.press('Escape')
  await page.evaluate(() =>
    Object.defineProperty(document, 'hasFocus', {
      value: () => false,
      configurable: true,
    }),
  )
  await page
    .getByRole('button', { name: 'Notify question', exact: true })
    .click()
  await expect
    .poll(() =>
      page.evaluate(() => Reflect.get(window, 'desktopNotifications')),
    )
    .toMatchObject([
      { body: 'Which deployment target?', requireInteraction: true },
    ])
})

test('resolving requests keeps a large minimized queue minimized while older candidates replenish', async ({
  page,
}) => {
  for (let index = 0; index < 4; index++)
    await page
      .getByRole('button', { name: 'Notify thirty', exact: true })
      .click()
  await expect(
    page.getByRole('button', {
      name: 'Notifications, 120 unread',
      exact: true,
    }),
  ).toBeVisible()
  const minimize = page
    .locator('[data-sonner-toast][data-front=true]')
    .getByRole('button', { name: 'Minimize', exact: true })
  await expect(minimize).toBeVisible()
  // Exercise queue state independently of hit testing on a crowded toast stack.
  await minimize.evaluate((button) => (button as HTMLButtonElement).click())
  await expect(page.locator('[data-sonner-toast]')).toHaveCount(0)
  await page
    .getByRole('button', { name: 'Resolve newest', exact: true })
    .click()
  await expect(
    page.getByRole('button', {
      name: 'Notifications, 119 unread',
      exact: true,
    }),
  ).toBeVisible()
  await expect(page.locator('[data-sonner-toast]')).toHaveCount(0)
})

test('an inbox destination adds one entry and Back returns to the start page', async ({
  page,
}) => {
  await page.getByRole('link', { name: 'Start page' }).click()
  await page.getByRole('button', { name: 'Notify shell', exact: true }).click()
  await page.getByRole('button', { name: 'Notifications, 1 unread' }).click()
  await page
    .getByRole('tabpanel', { name: 'Unread' })
    .getByRole('button', {
      name: /Review approval from Ada in Lifecycle/,
    })
    .click()
  await expect(page).toHaveURL(approvalURL('approval-chat'))
  await expect(page.getByRole('tabpanel', { name: 'Unread' })).not.toBeVisible()
  await page.goBack()
  await expect(page).toHaveURL('/?fixture=notifications')
  await page.goForward()
  await expect(page).toHaveURL(approvalURL('approval-chat'))
})

test('a removed task run resolves in place and preserves the exact source', async ({
  page,
}) => {
  await page.getByRole('button', { name: 'Notify removed run' }).click()
  const toast = page.locator('[data-sonner-toast]').filter({
    hasText: 'Finished the regression tests',
  })
  await toast.getByRole('button', { name: 'Show', exact: true }).click()
  await expect(page).toHaveURL('/tasks/navigation-task')
  await expect(
    page.getByRole('heading', { name: 'Review inbox' }),
  ).toBeVisible()

  await page.getByRole('button', { name: 'Notify shell', exact: true }).click()
  await page.getByRole('button', { name: 'Notifications, 1 unread' }).click()
  await page
    .getByRole('tabpanel', { name: 'Unread' })
    .getByRole('button', {
      name: /Review approval from Ada in Lifecycle/,
    })
    .click()
  await expect(page).toHaveURL(approvalURL('approval-chat', 1))
  await page.goBack()
  await expect(page).toHaveURL('/tasks/navigation-task')
  await page.goBack()
  await expect(page).toHaveURL('/?fixture=notifications&id=other-chat')
  await page.goForward()
  await expect(page).toHaveURL('/tasks/navigation-task')
})
