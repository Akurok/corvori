import { useActiveSessionId } from '@/hooks/chat'
import { createUsableContext } from '@/hooks/context'
import { useNotificationDelivery } from '@/hooks/notification-delivery'
import { useNotificationPreferences } from '@/hooks/notification-preferences'
import { useNotificationWorker } from '@/hooks/notification-worker'
import {
  type NotificationItem,
  isPendingNotification,
} from '@/lib/chat/notification-ui'
import { updateNotificationFavicon } from '@/lib/notification-favicon'
import { pageIsFocused } from '@/lib/notification-presence'
import { toast, toastError } from '@/lib/notifications'
import { api } from '@cv/convex/_generated/api'
import type { Id } from '@cv/convex/_generated/dataModel'
import {
  type NotificationApprovalAction,
  notificationPath,
} from '@cv/core/notification-actions'
import { useMutation, usePaginatedQuery, useQuery } from 'convex/react'
import {
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useState,
} from 'react'
import { useLocation } from 'wouter'

type NotificationContextValue = ReturnType<typeof useNotificationState>
const [NotificationContext, useNotifications] =
  createUsableContext<NotificationContextValue>('Notifications')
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

function useNotificationState() {
  const unreadResult = useQuery(api.notifications.list, { status: 'unread' })
  const read = useQuery(api.notifications.list, { status: 'read' }) ?? []
  const summary = useQuery(api.notifications.summary, {})

  const pendingIds = summary?.pendingIds
  const activeIds = useMemo(() => {
    if (!pendingIds || !unreadResult) return undefined
    return [...pendingIds, ...unreadResult.map((row) => row._id)]
  }, [pendingIds, unreadResult])
  const unreadCount =
    summary && unreadResult ? summary.attentionCount + unreadResult.length : 0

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
  const respondMutation = useMutation(api.notifications.respondApproval)
  const markAllReadMutation = useMutation(api.notifications.markAllRead)
  const markSessionRead = useMutation(api.notifications.markSessionRead)
  const discard = useMutation(api.notifications.discardSession)
  const clearReadMutation = useMutation(api.notifications.clearRead)

  const openDestination = useCallback(
    (sessionId: string, taskRunId?: string, documentId?: string) => {
      setInboxOpen(false)
      const currentId = new URLSearchParams(location.search).get('id')
      navigate(
        notificationPath(
          sessionId,
          currentId === sessionId ? undefined : taskRunId,
          import.meta.env.VITE_DOCUMENTS === 'true' ? documentId : undefined,
        ),
      )
    },
    [navigate, setInboxOpen],
  )
  useNotificationWorker(openDestination)

  const markRead = useCallback(
    (notification: NotificationItem) => {
      if (isPendingNotification(notification)) return
      const mutation =
        notification.requestState === 'expired'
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

  const respondApproval = useCallback(
    async (
      notification: NotificationItem,
      action: NotificationApprovalAction,
    ) => {
      try {
        const status = await respondMutation({
          notificationId: notification._id,
          action,
        })
        if (status === 'stale') {
          toast.info('This approval is no longer pending.')
        }
      } catch (error) {
        toastError(error)
        throw error
      }
    },
    [respondMutation],
  )

  useNotificationDelivery({
    unread: unreadResult,
    recent: summary?.recent,
    activeIds,
    activeSessionId,
    desktopEnabled: preferences.desktopEnabled,
    show,
    markRead,
    respond: respondApproval,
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

  return {
    unread,
    setEmbeddedSessionId,
    read,
    unreadCount,
    pendingCount: summary?.pendingCount ?? 0,
    inboxOpen,
    setInboxOpen,
    inboxTab,
    setInboxTab,
    ...preferences,
    openSession,
    show,
    markRead,
    respondApproval,
    markAllRead: () => {
      void markAllReadMutation({}).catch(toastError)
    },
    clearRead: () => {
      void clearReadMutation({}).catch(toastError)
    },
    canLoadMore:
      pending.status === 'CanLoadMore' || expired.status === 'CanLoadMore',
    loadMore: () => {
      if (pending.status === 'CanLoadMore') pending.loadMore(25)
      else if (expired.status === 'CanLoadMore') expired.loadMore(25)
    },
  }
}
