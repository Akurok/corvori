import { MarkdownSnippet } from '@/components/markdown/renderer'
import { Popover } from '@/components/ui'
import { isPendingNotification, notificationBody, type NotificationItem, notificationRequestLabel, notificationTitle } from '@/lib/chat/notification-ui'
import { cn, formatRelativeTime } from '@/lib/utils'

type NotificationMessageProps = {
  notification: NotificationItem
  onOpen: () => void
  inbox?: boolean
}

/** Renders a notification's title and preview. */
export function NotificationMessage({
  notification,
  onOpen,
  inbox,
}: NotificationMessageProps) {
  const Trigger = inbox ? Popover.Close : 'button'
  const label = notificationRequestLabel(notification)
  const approval = notification.kind === 'approval_required'
  const body = notificationBody(notification)
  const review = approval && isPendingNotification(notification)
  const action = review ? 'Review approval' : 'Open notification'
  return (
    <div className="min-w-0 flex-1 text-left">
      <div className="flex items-baseline gap-1">
        <Trigger
          data-row-trigger=""
          aria-label={`${action} from ${notification.actorName} in ${notification.sessionTitle}`}
          className="truncate font-medium after:absolute after:inset-0 after:z-1 after:rounded-lg"
          onClick={onOpen}
        >
          {notificationTitle(notification)}
        </Trigger>
        {inbox && (
          <span className="text-muted-foreground ml-auto shrink-0 text-xs">
            {formatRelativeTime(
              notification.readAt ?? notification._creationTime,
            )}
          </span>
        )}
      </div>
      {label && (
        <div className="text-m3-primary text-xs font-medium">{label}</div>
      )}
      {body && (
        <div
          className={cn(
            'text-muted-foreground text-sm wrap-anywhere',
            (approval || inbox) && 'line-clamp-2',
            !approval && '[&_a]:relative [&_a]:z-2',
          )}
        >
          {approval ? body : <MarkdownSnippet enableBreaks>{body}</MarkdownSnippet>}
        </div>
      )}
    </div>
  )
}
