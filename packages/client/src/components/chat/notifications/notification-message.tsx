import { isPendingNotification, notificationBody, type NotificationItem, notificationRequestLabel, notificationTitle } from '@/lib/chat/notification-ui'
import { cn, formatRelativeTime } from '@/lib/utils'

import { NotificationMarkdown } from './notification-markdown'

type NotificationMessageProps = {
  notification: NotificationItem
  onOpen: () => void
}

/** Builds the accessible label for opening a notification row or toast. */
export function notificationActionLabel(notification: NotificationItem) {
  const approval = notification.kind === 'approval_required'
  const review = approval && isPendingNotification(notification)
  const action = review ? 'Review approval' : 'Open notification'
  return `${action} from ${notification.actorName} in ${notification.sessionTitle}`
}

/** Renders a notification's title and preview inside a toast. */
export function NotificationMessage({
  notification,
  onOpen,
}: NotificationMessageProps) {
  return (
    <NotificationMessageContent
      notification={notification}
      title={
        <button
          data-row-trigger=''
          aria-label={notificationActionLabel(notification)}
          className='truncate font-medium after:absolute after:inset-0 after:z-1 after:rounded-lg'
          onClick={onOpen}
        >
          {notificationTitle(notification)}
        </button>
      }
    />
  )
}

type NotificationMessageContentProps = {
  notification: NotificationItem
  inbox?: boolean
  title?: React.ReactNode
}

/** Renders a notification's title, timestamp, request label, and body preview. */
export function NotificationMessageContent({
  notification,
  inbox = false,
  title,
}: NotificationMessageContentProps) {
  const label = notificationRequestLabel(notification)
  const approval = notification.kind === 'approval_required'
  const body = notificationBody(notification)

  return (
    <div className='min-w-0 flex-1 text-left'>
      <div className='flex items-baseline gap-1'>
        {title ?? (
          <span className='truncate font-medium'>
            {notificationTitle(notification)}
          </span>
        )}
        {inbox && (
          <span className='text-muted-foreground ml-auto shrink-0 text-xs'>
            {formatRelativeTime(
              notification.readAt ?? notification._creationTime,
            )}
          </span>
        )}
      </div>
      {label && <div className='text-m3-primary text-xs font-medium'>{label}</div>}
      {body && (
        <div
          className={cn(
            'text-muted-foreground text-sm wrap-anywhere',
            approval || inbox ? 'line-clamp-2' : 'line-clamp-4',
          )}
        >
          {approval
            ? body
            : <NotificationMarkdown interactive={!inbox}>{body}</NotificationMarkdown>}
        </div>
      )}
    </div>
  )
}
