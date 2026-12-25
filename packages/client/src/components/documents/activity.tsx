import { useUnreadNotificationSessionIds } from '@/components/chat/notifications/notification-provider'
import { SessionStatusDot } from '@/components/chat/sessions/session-status-dot'
import { useStreamingSessionIds } from '@/hooks/chat/sidebar-streaming'
import { createUsableContext } from '@/hooks/context'
import { type ReactNode, useMemo, useState } from 'react'
import type { Page } from './types'

type Activity = { streaming: Set<string>; unread: Set<string> }
const [ActivityContext, useActivity] = createUsableContext<Activity>('DocumentActivity')

/** Share one subscription across the tree, library and current editor. */
export function DocumentActivity(
  { pages, children }: { pages: Page[]; children: ReactNode },
) {
  const ids = useMemo(
    () =>
      pages.flatMap(page => page.sessionId && !page.archived ? [page.sessionId] : [])
        .sort(),
    [pages],
  )
  const [streaming, setStreaming] = useState(() => new Set<string>())
  useStreamingSessionIds(ids, setStreaming)
  const unread = useUnreadNotificationSessionIds()
  const value = useMemo(() => ({ streaming, unread }), [streaming, unread])
  return <ActivityContext value={value}>{children}</ActivityContext>
}

export function PageStatusDot({ page, className }: { page: Page; className?: string }) {
  const { streaming, unread } = useActivity()
  if (!page.sessionId || page.archived) return null
  return (
    <SessionStatusDot
      className={className}
      streaming={streaming.has(page.sessionId)}
      unread={unread.has(page.sessionId)}
    />
  )
}
