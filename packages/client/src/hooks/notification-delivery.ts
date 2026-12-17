import { showNotificationToast } from '@/components/chat/notifications/notification-toast'
import { useAccountId } from '@/hooks/account-scope'
import {
  type NotificationItem,
  isPendingNotification,
  notificationToastId,
} from '@/lib/chat/notification-ui'
import {
  closeAllDesktopNotifications,
  closeInactiveDesktopNotifications,
  showDesktopNotificationOnce,
} from '@/lib/notification-desktop'
import { pageIsFocused } from '@/lib/notification-presence'
import { toast, toastError } from '@/lib/notifications'
import { api } from '@cv/convex/_generated/api'
import { APP_ID } from '@cv/core/const'
import { useMutation } from 'convex/react'
import { useCallback, useEffect, useRef, useState } from 'react'

import { useTabPresence } from './notification-presence'

type DeliveryOptions = {
  unread: NotificationItem[] | undefined
  recent: NotificationItem[] | undefined
  activeIds: string[] | undefined
  activeSessionId: string | null
  desktopEnabled: boolean
  show: (notification: NotificationItem) => void
  markRead: (notification: NotificationItem) => void
  discardSession: (sessionId: string) => void
}

const MINIMIZED_KEY = `${APP_ID}:minimized-notifications`

function readMinimizedIds(key: string): Set<string> {
  try {
    const ids = JSON.parse(sessionStorage.getItem(key) ?? '[]')
    return new Set(Array.isArray(ids) ? ids : [])
  } catch {
    return new Set()
  }
}

function belongsToSession(notification: NotificationItem, sessionId: string | null) {
  return notification.sessionId === sessionId
    || notification.approval?.sessionId === sessionId
}

/** Projects the queue into Sonner without treating dismissal as resolution. */
export function useNotificationDelivery(options: DeliveryOptions) {
  const { activeIds, activeSessionId, recent, unread } = options
  const userId = useAccountId()
  const storageKey = `${MINIMIZED_KEY}:${userId}`
  const presence = useTabPresence(userId, activeSessionId)
  const { probe, revision, surfaceFor } = presence
  const markManyRead = useMutation(api.notifications.markManyRead)
  const [minimizedIds, setMinimizedIds] = useState(() =>
    readMinimizedIds(storageKey),
  )
  const known = useRef<Set<string> | null>(null)
  const startupBoundary = useRef(0)
  const surfaced = useRef(new Map<string, NotificationItem>())
  const ordinaryToasts = useRef(new Map<string, NotificationItem>())
  const viewed = useRef(new Set<string>())
  const delivery = useRef(Promise.resolve())

  const latest = useRef(options)
  useEffect(() => {
    latest.current = options
  })

  const minimize = useCallback(() => {
    const activeIds = latest.current.activeIds
    if (activeIds) setMinimizedIds(new Set(activeIds))
  }, [])

  useEffect(() => {
    if (!options.activeIds) return
    const ids = options.activeIds.filter((id) => minimizedIds.has(id))
    try {
      sessionStorage.setItem(storageKey, JSON.stringify(ids))
    } catch {
      /* Queue durability does not depend on browser storage. */
    }
  }, [storageKey, minimizedIds, options.activeIds])

  useEffect(() => {
    if (options.activeIds)
      void closeInactiveDesktopNotifications(
        userId,
        options.activeIds,
        pageIsFocused() ? options.activeSessionId : null,
      ).catch(toastError)
  }, [userId, options.activeIds, options.activeSessionId, presence])

  useEffect(() => {
    if (!options.desktopEnabled)
      void closeAllDesktopNotifications(userId).catch(toastError)
  }, [userId, options.desktopEnabled])

  useEffect(() => {
    if (!activeIds) return
    if (viewed.current.size > 0) {
      const active = new Set(activeIds)
      for (const id of viewed.current) {
        if (!active.has(id)) viewed.current.delete(id)
      }
    }
    if (!activeSessionId || !pageIsFocused() || !recent) return

    const notificationIds = recent
      .filter((item) =>
        !viewed.current.has(item._id)
        && belongsToSession(item, activeSessionId)
      )
      .map((item) => item._id)
    if (notificationIds.length === 0) return
    // Hide these immediately while the updated queue reaches this and other tabs.
    for (const id of notificationIds) viewed.current.add(id)
    void markManyRead({ notificationIds }).catch((error) => {
      for (const id of notificationIds) viewed.current.delete(id)
      toastError(error)
    })
  }, [activeIds, activeSessionId, recent, revision, markManyRead])

  const mounted = useRef(false)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])

  useEffect(() => {
    if (!recent || !unread) return
    const items = [...unread, ...recent]

    const previous = known.current
    if (!previous) {
      known.current = new Set(items.map((item) => item._id))
      startupBoundary.current = Math.max(
        0,
        ...items.map((item) => item._creationTime),
      )
      return
    }

    const added = items
      .filter(
        (item) =>
          !previous.has(item._id) &&
          item._creationTime >= startupBoundary.current,
      )
      .sort(
        (a, b) =>
          a._creationTime - b._creationTime || a._id.localeCompare(b._id),
      )

    for (const item of items) {
      previous.add(item._id)
    }
    const focusedSessionId = pageIsFocused() ? activeSessionId : null
    for (const item of added) {
      const important = isPendingNotification(item)
      if (belongsToSession(item, focusedSessionId)) {
        if (!important && !item.taskRunId) {
          latest.current.discardSession(item.sessionId)
        }
        continue
      }
      delivery.current = delivery.current
        .then(async () => {
          if (!mounted.current) return
          await probe()
          if (!mounted.current || viewed.current.has(item._id)) return

          const current = latest.current
          if (!current.activeIds?.includes(item._id)) return

          const surface = surfaceFor(item.sessionId, item.approval?.sessionId)

          if (surface === 'discard' && !important && !item.taskRunId) {
            current.discardSession(item.sessionId)
          }
          if (surface === 'toast' && !important) {
            ordinaryToasts.current.set(item._id, item)
            showNotificationToast(
              item,
              current.show,
              current.markRead,
            )
          }
          if (surface === 'desktop' && current.desktopEnabled) {
            await showDesktopNotificationOnce(
              userId,
              item,
              () =>
                mounted.current
                && latest.current.desktopEnabled
                && !viewed.current.has(item._id)
                && surfaceFor(item.sessionId, item.approval?.sessionId) === 'desktop'
                && Boolean(latest.current.activeIds?.includes(item._id)),
            )
          }
        })
        .catch(toastError)
    }
  }, [userId, unread, recent, activeSessionId, probe, surfaceFor])

  useEffect(() => {
    let cancelled = false
    const sync = async () => {
      await probe()
      if (cancelled) return

      const current = latest.current
      const candidates = current.activeIds
        ? (current.recent ?? [])
          .filter((item) => !minimizedIds.has(item._id) && !viewed.current.has(item._id))
          .filter((item) =>
            surfaceFor(item.sessionId, item.approval?.sessionId) === 'toast'
          )
          .slice(0, 3)
        : []

      for (const [id, item] of ordinaryToasts.current) {
        const active = current.unread?.some((unread) => unread._id === id)
        if (active && surfaceFor(item.sessionId) === 'toast') continue
        toast.dismiss(notificationToastId(id))
        ordinaryToasts.current.delete(id)
      }

      const ids = new Set<string>(candidates.map((item) => item._id))
      for (const id of surfaced.current.keys()) {
        if (!ids.has(id)) {
          toast.dismiss(notificationToastId(id))
          surfaced.current.delete(id)
        }
      }

      for (const item of [...candidates].reverse()) {
        if (
          JSON.stringify(surfaced.current.get(item._id)) ===
          JSON.stringify(item)
        )
          continue
        surfaced.current.set(item._id, item)
        showNotificationToast(
          item,
          current.show,
          current.markRead,
          minimize,
        )
      }
    }

    void sync().catch(toastError)

    return () => {
      cancelled = true
    }
  }, [
    options.recent,
    options.unread,
    options.activeIds,
    options.activeSessionId,
    presence,
    minimizedIds,
    minimize,
    probe,
    surfaceFor,
  ])

  useEffect(
    () => () => {
      for (const id of surfaced.current.keys())
        toast.dismiss(notificationToastId(id))
      surfaced.current.clear()
      for (const id of ordinaryToasts.current.keys())
        toast.dismiss(notificationToastId(id))
      ordinaryToasts.current.clear()
    },
    [],
  )
}
