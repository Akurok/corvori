import { useAccountId } from '@/hooks/account-scope'
import { registerNotificationWorker, supportsDesktopNotifications } from '@/lib/notification-desktop'
import { acknowledgeWorkerAction, drainPendingWorkerActions, isWorkerAction } from '@/lib/notification-worker-actions'
import { toastError } from '@/lib/notifications'
import { api } from '@cv/convex/_generated/api'
import type { Id } from '@cv/convex/_generated/dataModel'
import type { NotificationApprovalTarget, NotificationWorkerAction } from '@cv/core/notification-actions'
import { useMutation } from 'convex/react'
import { ConvexError } from 'convex/values'
import { useCallback, useEffect } from 'react'

/** Replays durable desktop clicks for the authenticated account. */
export function useNotificationWorker(
  openDestination: (
    sessionId: string,
    taskRunId?: string,
    approval?: NotificationApprovalTarget,
    documentId?: string,
  ) => void,
) {
  const userId = useAccountId()
  const markManyRead = useMutation(api.notifications.markManyRead)

  const apply = useCallback(
    async (action: NotificationWorkerAction, signal: AbortSignal) => {
      if (signal.aborted || action.userId !== userId) return
      try {
        await markManyRead({
          notificationIds: [action.notificationId as Id<'notifications'>],
        })
        if (!signal.aborted && action.action === 'show' && action.sessionId) {
          openDestination(action.sessionId, action.taskRunId, action.approvalTarget,
            action.documentId)
          window.focus()
        }
      } catch (error) {
        const code = error instanceof ConvexError ? error.data?.code : undefined
        if (code !== 403 && code !== 404) throw error
        if (!signal.aborted) toastError(error)
      }
      if (!signal.aborted) acknowledgeWorkerAction(action)
    },
    [markManyRead, openDestination, userId],
  )

  useEffect(() => {
    if (!supportsDesktopNotifications()) return
    const controller = new AbortController()
    const { signal } = controller
    const inFlight = new Map<string, Promise<void>>()

    function handle(action: NotificationWorkerAction) {
      const key = action.requestId ?? action.notificationId
      const pending = inFlight.get(key)
      if (pending) return pending
      const result = apply(action, signal).finally(() => inFlight.delete(key))
      inFlight.set(key, result)
      return result
    }

    const onMessage = (event: MessageEvent<unknown>) => {
      if (isWorkerAction(event.data) && event.data.userId === userId) {
        void handle(event.data).catch(toastError)
      }
    }
    const drain = () => {
      void registerNotificationWorker()
        .then(() => drainPendingWorkerActions(userId, handle, signal))
        .catch(toastError)
    }

    navigator.serviceWorker.addEventListener('message', onMessage)
    window.addEventListener('focus', drain)
    drain()

    return () => {
      controller.abort()
      navigator.serviceWorker.removeEventListener('message', onMessage)
      window.removeEventListener('focus', drain)
    }
  }, [apply, userId])
}
