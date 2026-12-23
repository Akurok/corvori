import { RippleButton } from '@/components/ui'
import {
  type NotificationItem,
  isPendingNotification,
  notificationToastId,
} from '@/lib/chat/notification-ui'
import { toast } from '@/lib/notifications'

import { NotificationAvatar } from './notification-avatar'
import { NotificationMessage } from './notification-message'

type NotificationToastProps = {
  notification: NotificationItem
  onShow: () => void
  onRead: () => void
  onMinimize?: () => void
}

function NotificationToast({
  notification,
  onShow,
  onRead,
  onMinimize,
}: NotificationToastProps) {
  const pending = isPendingNotification(notification)
  const action = !pending
    ? 'Show'
    : notification.kind === 'approval_required'
    ? 'Review'
    : 'Open chat'
  return (
    <div className="bg-popover text-popover-foreground ring-foreground/10 flex w-96 max-w-[calc(100vw-2rem)] gap-3 rounded-xl p-3 shadow-md ring-1">
      <NotificationAvatar notification={notification} className="size-9" />
      <div className="min-w-0 flex-1">
        <div className="relative">
          <NotificationMessage notification={notification} onOpen={onShow} />
        </div>
        <div className="mt-2 flex flex-wrap justify-end gap-1">
          {!pending && (
            <RippleButton variant="stealth" size="sm" onClick={onRead}>
              Dismiss
            </RippleButton>
          )}
          {onMinimize && (
            <RippleButton variant="stealth" size="sm" onClick={onMinimize}>
              Minimize
            </RippleButton>
          )}
          <RippleButton variant="primary" size="sm" onClick={onShow}>
            {action}
          </RippleButton>
        </div>
      </div>
    </div>
  )
}

/** Shows a notification with a shortcut to its chat. */
export function showNotificationToast(
  notification: NotificationItem,
  show: (notification: NotificationItem) => void,
  markRead: (notification: NotificationItem) => void,
  onMinimize?: () => void,
) {
  const id = notificationToastId(notification._id)
  toast.custom(
    () => (
      <NotificationToast
        notification={notification}
        onShow={() => {
          show(notification)
          if (!isPendingNotification(notification)) toast.dismiss(id)
        }}
        onMinimize={onMinimize}
        onRead={() => {
          markRead(notification)
          toast.dismiss(id)
        }}
      />
    ),
    {
      id,
      duration: isPendingNotification(notification) ? Infinity : undefined,
      dismissible: !isPendingNotification(notification),
    },
  )
}
