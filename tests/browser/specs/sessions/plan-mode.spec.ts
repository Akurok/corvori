import type { WebSocketRoute } from '@playwright/test'
import { expect, test } from '@playwright/test'

type Request =
  | {
    type: 'ModifyQuerySet'
    baseVersion: number
    newVersion: number
    modifications: { queryId: number }[]
  }
  | {
    type: 'Mutation'
    requestId: number
    args: [{ mode: 'plan' | 'normal' }]
  }

const stateVersion = (querySet: number) => ({
  querySet,
  ts: 'AAAAAAAAAAA=',
  identity: 0,
})

function respond(
  socket: WebSocketRoute,
  request: Extract<Request, { type: 'ModifyQuerySet' }>,
) {
  socket.send(JSON.stringify({
    type: 'Transition',
    startVersion: stateVersion(request.baseVersion),
    endVersion: stateVersion(request.newVersion),
    modifications: request.modifications.map(({ queryId }) => ({
      type: 'QueryUpdated',
      queryId,
      value: 'normal',
      logLines: [],
      journal: null,
    })),
  }))
}

test('switches plan mode without a workspace while the server is pending and rolls back failures', async ({ page }) => {
  const mutations: string[] = []
  let loadMode: (() => void) | undefined
  let rejectToggle: (() => void) | undefined
  await page.routeWebSocket('wss://plan-mode.fixture.test/**', (socket) => {
    socket.onMessage((data) => {
      const request = JSON.parse(String(data)) as Request
      if (request.type === 'ModifyQuerySet') {
        loadMode = () => respond(socket, request)
      }
      if (request.type === 'Mutation') {
        mutations.push(request.args[0].mode)
        rejectToggle = () => socket.send(JSON.stringify({
          type: 'MutationResponse',
          requestId: request.requestId,
          success: false,
          result: 'Plan mode could not be saved',
          logLines: [],
        }))
      }
    })
  })

  await page.goto('/?fixture=notes&id=notes&planMode&composer')
  await page.getByRole('button', { name: 'Composer actions' }).click()
  const mode = page.getByRole('menuitem', { name: 'Plan mode' })
    .getByRole('switch')
  const indicator = page.getByRole('button', { name: 'Disable plan mode' })
  await expect(mode).toHaveAttribute('aria-checked', 'false')
  await mode.click()
  await expect.poll(() => mutations).toEqual(['plan'])
  await expect(mode).toHaveAttribute('aria-checked', 'true')
  await expect(indicator).toBeVisible()

  loadMode!()
  rejectToggle!()
  await expect(mode).toHaveAttribute('aria-checked', 'false')
  await expect(indicator).toBeHidden()

  await mode.click()
  await expect(indicator).toBeVisible()
  await mode.click()
  await expect.poll(() => mutations).toEqual(['plan', 'plan', 'normal'])
  await expect(mode).toHaveAttribute('aria-checked', 'false')
  await expect(indicator).toBeHidden()
})
