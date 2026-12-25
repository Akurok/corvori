/// <reference types="bun-types" />
import { describe, expect, mock, test } from 'bun:test'
import { runInNewContext } from 'node:vm'

type WorkerEvent = {
  action: string
  notification: { close: () => void; data: Record<string, unknown> }
  waitUntil: (promise: Promise<unknown>) => void
}

type WorkerMessageEvent = {
  data: unknown
  source?: { focus: () => Promise<unknown> }
  waitUntil: WorkerEvent['waitUntil']
}
type WorkerListener = (event: WorkerEvent | WorkerMessageEvent) => void

/** Loads the public worker with browser APIs replaced by focused test doubles. */
async function loadWorker(windows: object[]) {
  const listeners = new Map<string, WorkerListener>()
  const openWindow = mock(async () => undefined)
  const source = await Bun.file(
    new URL(
      import.meta.resolve('~/packages/client/public/notification-worker.js'),
    ),
  ).text()
  const self = {
    location: { origin: 'https://example.test' },
    addEventListener: (type: string, listener: WorkerListener) =>
      listeners.set(type, listener),
    clients: {
      matchAll: mock(async () => windows),
      openWindow,
      claim: mock(async () => undefined),
    },
    skipWaiting: mock(async () => undefined),
  }
  const stored = new Map<string, Response>()
  const cache = {
    put: mock(async (url: URL, response: Response) => {
      stored.set(url.href, response)
    }),
    delete: mock(async (url: URL) => stored.delete(url.href)),
  }
  const caches = { open: mock(async () => cache) }
  runInNewContext(source, { self, caches, URL, Response })
  return { listeners, openWindow, stored }
}

describe('notification service worker', () => {
  test('ignores a direct approval action', async () => {
    const postMessage = mock(() => undefined)
    const { listeners, stored, openWindow } = await loadWorker([{ postMessage }])
    const waitUntil = mock(() => undefined)
    listeners.get('notificationclick')?.({
      action: 'allow-session',
      notification: {
        close: mock(() => undefined),
        data: { userId: 'owner', notificationId: 'n', sessionId: 's' },
      },
      waitUntil,
    })
    expect(waitUntil).not.toHaveBeenCalled()
    expect(postMessage).not.toHaveBeenCalled()
    expect(openWindow).not.toHaveBeenCalled()
    expect(stored.size).toBe(0)
  })

  test('opens a page and queues approval review when no tab exists', async () => {
    const { listeners, stored, openWindow } = await loadWorker([])
    const approvalTarget = { sessionId: 'child', key: 'target' }
    let pending: Promise<unknown> | undefined
    listeners.get('notificationclick')?.({
      action: '',
      notification: {
        close: mock(() => undefined),
        data: {
          userId: 'owner',
          notificationId: 'n',
          sessionId: 's',
          documentId: 'd',
          approvalTarget,
        },
      },
      waitUntil: (promise) => {
        pending = promise
      },
    })
    await pending
    expect(openWindow).toHaveBeenCalledWith('https://example.test/')
    expect(await [...stored.values()][0].json()).toMatchObject({
      action: 'show',
      notificationId: 'n',
      documentId: 'd',
      approvalTarget,
    })
  })

  test('Dismiss queues only a read action without opening a page', async () => {
    const { listeners, stored, openWindow } = await loadWorker([])
    let pending: Promise<unknown> | undefined
    listeners.get('notificationclick')?.({
      action: 'dismiss',
      notification: {
        close: mock(() => undefined),
        data: { userId: 'owner', notificationId: 'n', sessionId: 's' },
      },
      waitUntil: (promise) => {
        pending = promise
      },
    })
    await pending
    expect(openWindow).not.toHaveBeenCalled()
    expect(await [...stored.values()][0].json()).toMatchObject({
      action: 'read',
    })
  })

  test('routes a default click through an existing page without reloading it', async () => {
    const postMessage = mock(() => undefined)
    const focus = mock(async () => undefined)
    const navigate = mock(async () => undefined)
    const otherPost = mock(() => undefined)
    const { listeners, openWindow, stored } = await loadWorker([
      {
        focused: false,
        visibilityState: 'visible',
        postMessage,
        focus,
        navigate,
      },
      { visibilityState: 'hidden', postMessage: otherPost },
    ])
    let pending: Promise<unknown> | undefined

    listeners.get('notificationclick')?.({
      action: '',
      notification: {
        close: mock(() => undefined),
        data: {
          userId: 'owner',
          notificationId: 'notification_1',
          sessionId: 'session_1',
          approvalTarget: { sessionId: 'child', key: 'target' },
        },
      },
      waitUntil: (promise) => {
        pending = promise
      },
    })
    await pending

    expect(postMessage).toHaveBeenCalledWith({
      type: 'corvori:notification-action',
      action: 'show',
      userId: 'owner',
      notificationId: 'notification_1',
      sessionId: 'session_1',
      requestId: 'notification_1:show',
      approvalTarget: { sessionId: 'child', key: 'target' },
    })
    expect(otherPost).not.toHaveBeenCalled()
    expect(stored.size).toBe(1)
    expect(focus).not.toHaveBeenCalled()
    listeners.get('message')?.({
      data: {
        type: 'corvori:notification-action-ack',
        requestId: 'notification_1:show',
        userId: 'owner',
        focus: true,
      },
      source: { focus },
      waitUntil: (promise) => {
        pending = promise
      },
    })
    await pending
    expect(stored.size).toBe(0)
    expect(focus).toHaveBeenCalledTimes(1)
    expect(navigate).not.toHaveBeenCalled()
    expect(openWindow).not.toHaveBeenCalled()
  })
})
