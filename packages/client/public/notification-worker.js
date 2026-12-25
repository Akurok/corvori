/* global self, caches, URL, Response */

// This standalone worker shares its wire values with core/notification-actions.
const APP_ID = 'corvori'
const ACTION_CACHE = `${APP_ID}-notification-actions-v3`
const ACTION_PATH = '/__notification_actions__/'

self.addEventListener('install', (event) => {
  event.waitUntil(self.skipWaiting())
})

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim())
})

// Retain the selected action until an authenticated page acknowledges it.
self.addEventListener('notificationclick', (event) => {
  event.notification.close()
  const { userId, notificationId, sessionId, taskRunId, documentId, approvalTarget } =
    event.notification.data || {}
  if (typeof userId !== 'string' || !userId || !notificationId) return
  if (event.action && event.action !== 'dismiss') return
  const action = event.action === 'dismiss' ? 'read' : 'show'
  event.waitUntil(
    deliverAction({
      type: `${APP_ID}:notification-action`,
      action,
      userId,
      notificationId,
      sessionId,
      taskRunId,
      approvalTarget,
      documentId,
      requestId: `${notificationId}:${action}`,
    }),
  )
})

self.addEventListener('message', (event) => {
  if (event.data?.type !== `${APP_ID}:notification-action-ack`) return
  const { requestId, userId, focus } = event.data
  if (typeof requestId !== 'string' || typeof userId !== 'string') return
  event.waitUntil(
    caches.open(`${ACTION_CACHE}:${userId}`).then(async (cache) => {
      if ((await cache.delete(actionUrl(requestId))) && focus) {
        await event.source?.focus?.()
      }
    }),
  )
})

function actionUrl(requestId) {
  return new URL(
    `${ACTION_PATH}${encodeURIComponent(requestId)}`,
    self.location.origin,
  )
}

/** Delivers the click to one page or queues it until the account signs in. */
async function deliverAction(action) {
  const windows = await self.clients.matchAll({
    type: 'window',
    includeUncontrolled: true,
  })
  const client =
    windows.find((window) => window.focused) ||
    windows.find((window) => window.visibilityState === 'visible') ||
    windows[0]
  const cache = await caches.open(`${ACTION_CACHE}:${action.userId}`)
  await cache.put(
    actionUrl(action.requestId),
    new Response(JSON.stringify(action)),
  )
  if (client) {
    client.postMessage(action)
    return
  }
  if (action.action === 'read' || !action.sessionId) return
  return self.clients.openWindow(new URL('/', self.location.origin).href)
}
