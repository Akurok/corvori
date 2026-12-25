import { useActiveSessionId } from '@/hooks/chat'
import { createUsableContext } from '@/hooks/context'
import { useNotificationDelivery } from '@/hooks/notification-delivery'
import { useNotificationPreferences } from '@/hooks/notification-preferences'
import { useNotificationWorker } from '@/hooks/notification-worker'
import { isPendingNotification, notificationApprovalTarget, type NotificationItem } from '@/lib/chat/notification-ui'
import { updateNotificationFavicon } from '@/lib/notification-favicon'
import { pageIsFocused } from '@/lib/notification-presence'
import { toastError } from '@/lib/notifications'
import { api } from '@cv/convex/_generated/api'
import type { Id } from '@cv/convex/_generated/dataModel'
import { type NotificationApprovalTarget, notificationPath } from '@cv/core/notification-actions'
import { useMutation, usePaginatedQuery, useQuery } from 'convex/react'
import { type ReactNode, useCallback, useEffect, useMemo, useState } from 'react'
import { useLocation } from 'wouter'

type NotificationContextValue = ReturnType<typeof useNotificationState>
const [NotificationContext, useNotifications] = createUsableContext<
  NotificationContextValue
>('Notifications')
export { useNotifications }

/** Give an embedded conversation the same read and delivery behavior as chat. */
export function useVisibleNotificationSession(sessionId?: string) {
  const { setEmbeddedSessionId } = useNotifications()
  useEffect(() => {
    if (!sessionId) return
    setEmbeddedSessionId(sessionId)
    return () => {
      setEmbeddedSessionId(current => current === sessionId ? null : current)
    }
  }, [sessionId, setEmbeddedSessionId])
}

/** Returns the session IDs represented by unread activity or pending requests. */
export function useUnreadNotificationSessionIds() {
  const { unread } = useNotifications()
  return useMemo(
    () => new Set<string>(unread.map((item) => item.sessionId)),
    [unread],
  )
}

/** Coordinates reactive inbox data, request responses, and notification surfaces. */
export function NotificationProvider({ children }: { children: ReactNode }) {
  const value = useNotificationState()
  return (
    <NotificationContext.Provider value={value}>
      {children}
    </NotificationContext.Provider>
  )
}

const EMPTY_NOTIFICATIONS: NotificationItem[] = []

function useNotificationState() {
  const unreadResult = useQuery(api.notifications.list, { status: 'unread' })
  const read = useQuery(api.notifications.list, { status: 'read' }) ?? EMPTY_NOTIFICATIONS
  const summary = useQuery(api.notifications.summary, {})

  const unviewedPendingIds = summary?.unviewedPendingIds
  const activeIds = useMemo(() => {
    if (!unviewedPendingIds || !unreadResult) return undefined
    return [...unviewedPendingIds, ...unreadResult.map((row) => row._id)]
  }, [unviewedPendingIds, unreadResult])
  const unreadCount = summary && unreadResult
    ? summary.attentionCount + unreadResult.length
    : 0

  const pending = usePaginatedQuery(
    api.notifications.pendingPage,
    { state: 'pending' },
    { initialNumItems: 25 },
  )

  const expired = usePaginatedQuery(
    api.notifications.pendingPage,
    { state: 'expired' },
    { initialNumItems: 25 },
  )

  const unread = useMemo(
    () => [...pending.results, ...expired.results, ...(unreadResult ?? [])],
    [pending.results, expired.results, unreadResult],
  )

  const preferences = useNotificationPreferences()
  const [embeddedSessionId, setEmbeddedSessionId] = useState<string | null>(null)
  const activeSessionId = useActiveSessionId() ?? embeddedSessionId
  const [, navigate] = useLocation()
  const [inboxOpen, updateInboxOpen] = useState(false)
  const [inboxTab, setInboxTab] = useState('unread')

  const setInboxOpen = useCallback((value: boolean) => {
    if (value) setInboxTab('unread')
    updateInboxOpen(value)
  }, [])

  const markReadMutation = useMutation(api.notifications.markRead)
  const acknowledgeMutation = useMutation(api.notifications.acknowledge)
  const markAllReadMutation = useMutation(api.notifications.markAllRead)
  const markSessionRead = useMutation(api.notifications.markSessionRead)
  const discard = useMutation(api.notifications.discardSession)
  const clearReadMutation = useMutation(api.notifications.clearRead)

  const openDestination = useCallback(
    (
      sessionId: string,
      taskRunId?: string,
      approval?: NotificationApprovalTarget,
      documentId?: string,
    ) => {
      setInboxOpen(false)
      const currentId = new URLSearchParams(location.search).get('id')
      navigate(
        notificationPath(
          sessionId,
          currentId === sessionId ? undefined : taskRunId,
          approval,
          documentId,
        ),
      )
    },
    [navigate, setInboxOpen],
  )
  useNotificationWorker(openDestination)

  const markRead = useCallback(
    (notification: NotificationItem) => {
      if (isPendingNotification(notification)) return
      const mutation = notification.requestState === 'expired'
        ? acknowledgeMutation
        : markReadMutation
      void mutation({ notificationId: notification._id }).catch(toastError)
    },
    [acknowledgeMutation, markReadMutation],
  )

  const openSession = useCallback(
    (notification: NotificationItem) => {
      openDestination(
        notification.sessionId,
        notification.taskRunId,
        notificationApprovalTarget(notification),
        notification.documentId,
      )
      if (!notification.attention) markRead(notification)
    },
    [markRead, openDestination],
  )

  const show = useCallback(
    (notification: NotificationItem) => {
      openSession(notification)
      window.focus()
    },
    [openSession],
  )

  const discardSession = useCallback(
    (sessionId: string) => {
      void discard({ sessionId: sessionId as Id<'sessions'> }).catch(toastError)
    },
    [discard],
  )

  useNotificationDelivery({
    unread: unreadResult,
    recent: summary?.recent,
    activeIds,
    activeSessionId,
    desktopEnabled: preferences.desktopEnabled,
    show,
    markRead,
    discardSession,
  })

  useEffect(() => {
    updateNotificationFavicon(unreadCount)
  }, [unreadCount])

  useEffect(() => {
    if (!activeSessionId) return
    const markCurrent = () => {
      if (pageIsFocused()) {
        void markSessionRead({
          sessionId: activeSessionId as Id<'sessions'>,
        }).catch(toastError)
      }
    }

    markCurrent()
    window.addEventListener('focus', markCurrent)
    document.addEventListener('visibilitychange', markCurrent)

    return () => {
      window.removeEventListener('focus', markCurrent)
      document.removeEventListener('visibilitychange', markCurrent)
    }
  }, [activeSessionId, markSessionRead])

  const markAllRead = useCallback(() => {
    void markAllReadMutation({}).catch(toastError)
  }, [markAllReadMutation])

  const clearRead = useCallback(() => {
    void clearReadMutation({}).catch(toastError)
  }, [clearReadMutation])

  const pendingStatus = pending.status
  const pendingLoadMore = pending.loadMore
  const expiredStatus = expired.status
  const expiredLoadMore = expired.loadMore
  const canLoadMore = pendingStatus === 'CanLoadMore' || expiredStatus === 'CanLoadMore'

  const loadMore = useCallback(() => {
    if (pendingStatus === 'CanLoadMore') pendingLoadMore(25)
    else if (expiredStatus === 'CanLoadMore') expiredLoadMore(25)
  }, [pendingStatus, pendingLoadMore, expiredStatus, expiredLoadMore])

  const pendingCount = summary?.pendingCount ?? 0

  return useMemo(
    () => ({
      unread,
      setEmbeddedSessionId,
      read,
      unreadCount,
      pendingCount,
      inboxOpen,
      setInboxOpen,
      inboxTab,
      setInboxTab,
      ...preferences,
      openSession,
      show,
      markRead,
      markAllRead,
      clearRead,
      canLoadMore,
      loadMore,
    }),
    [
      unread,
      read,
      unreadCount,
      pendingCount,
      inboxOpen,
      setInboxOpen,
      inboxTab,
      preferences,
      openSession,
      show,
      markRead,
      markAllRead,
      clearRead,
      canLoadMore,
      loadMore,
    ],
  )
}
