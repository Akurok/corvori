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
import { APP_ID } from '@cv/core/const'
import type { NotificationApprovalAction } from '@cv/core/notification-actions'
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
  respond: (
    notification: NotificationItem,
    action: NotificationApprovalAction,
  ) => Promise<void>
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

/** Projects the queue into Sonner without treating dismissal as resolution. */
export function useNotificationDelivery(options: DeliveryOptions) {
  const userId = useAccountId()
  const storageKey = `${MINIMIZED_KEY}:${userId}`
  const presence = useTabPresence(userId, options.activeSessionId)
  const { probe, surfaceFor } = presence
  const [minimizedIds, setMinimizedIds] = useState(() =>
    readMinimizedIds(storageKey),
  )
  const known = useRef<Set<string> | null>(null)
  const startupBoundary = useRef(0)
  const surfaced = useRef(new Map<string, NotificationItem>())
  const ordinaryToasts = useRef(new Map<string, NotificationItem>())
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

  const mounted = useRef(false)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])

  useEffect(() => {
    if (!options.recent || !options.unread) return
    const items = [...options.unread, ...options.recent]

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
    for (const item of added) {
      delivery.current = delivery.current
        .then(async () => {
          if (!mounted.current) return
          const current = latest.current
          const exists = [
            ...(current.unread ?? []),
            ...(current.recent ?? []),
          ].some((candidate) => candidate._id === item._id)
          if (!exists) return

          const important = isPendingNotification(item)
          await probe()
          if (!mounted.current) return
          const surface = surfaceFor(item.sessionId)

          if (surface === 'discard' && !important && !item.taskRunId) {
            current.discardSession(item.sessionId)
          }
          if (surface === 'toast' && !important) {
            ordinaryToasts.current.set(item._id, item)
            showNotificationToast(
              item,
              current.show,
              current.markRead,
              current.respond,
            )
          }
          if (surface === 'desktop' && current.desktopEnabled) {
            await showDesktopNotificationOnce(
              userId,
              item,
              () =>
                mounted.current &&
                latest.current.desktopEnabled &&
                surfaceFor(item.sessionId) === 'desktop' &&
                [
                  ...(latest.current.unread ?? []),
                  ...(latest.current.recent ?? []),
                ].some((candidate) => candidate._id === item._id),
            )
          }
        })
        .catch(toastError)
    }
  }, [userId, options.unread, options.recent, probe, surfaceFor])

  useEffect(() => {
    let cancelled = false
    const sync = async () => {
      const current = latest.current
      await probe()
      if (cancelled) return

      const candidates = current.activeIds
        ? (current.recent ?? [])
            .filter((item) => !minimizedIds.has(item._id))
            .filter((item) => surfaceFor(item.sessionId) === 'toast')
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
          current.respond,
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
