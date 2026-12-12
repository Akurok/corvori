import { RippleButton } from '@/components/ui'
import {
  type NotificationItem,
  isPendingNotification,
  notificationToastId,
} from '@/lib/chat/notification-ui'
import { toast } from '@/lib/notifications'
import type { NotificationApprovalAction } from '@cv/core/notification-actions'

import { NotificationApprovalActions } from './notification-approval-actions'
import { NotificationAvatar } from './notification-avatar'
import { NotificationMessage } from './notification-message'

type NotificationToastProps = {
  notification: NotificationItem
  onShow: () => void
  onRead: () => void
  onMinimize?: () => void
  onRespond: (action: NotificationApprovalAction) => Promise<void>
}

function NotificationToast({
  notification,
  onShow,
  onRead,
  onRespond,
  onMinimize,
}: NotificationToastProps) {
  return (
    <div className="bg-popover text-popover-foreground ring-foreground/10 flex w-96 max-w-[calc(100vw-2rem)] gap-3 rounded-xl p-3 shadow-md ring-1">
      <NotificationAvatar notification={notification} className="size-9" />
      <div className="min-w-0 flex-1">
        <div className="relative">
          <NotificationMessage notification={notification} onOpen={onShow} />
        </div>
        {notification.approvalActions?.length > 0 ? (
          <NotificationApprovalActions
            options={notification.approvalActions}
            onRespond={onRespond}
          />
        ) : (
          <div className="mt-2 flex flex-wrap gap-1">
            {!isPendingNotification(notification) && (
              <RippleButton variant="stealth" size="sm" onClick={onRead}>
                Dismiss
              </RippleButton>
            )}
            <RippleButton variant="primary" size="sm" onClick={onShow}>
              {notification.documentId
                ? 'Open document'
                : isPendingNotification(notification) ? 'Open chat' : 'Show'}
            </RippleButton>
          </div>
        )}
        {onMinimize && (
          <RippleButton
            variant="stealth"
            size="sm"
            className="mt-2"
            onClick={onMinimize}
          >
            Minimize
          </RippleButton>
        )}
      </div>
    </div>
  )
}

/** Shows an in-app notification with responses scoped to one tool call. */
export function showNotificationToast(
  notification: NotificationItem,
  show: (notification: NotificationItem) => void,
  markRead: (notification: NotificationItem) => void,
  respond: (
    notification: NotificationItem,
    action: NotificationApprovalAction,
  ) => Promise<void>,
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
        onRespond={(action) => respond(notification, action)}
      />
    ),
    {
      id,
      duration: isPendingNotification(notification) ? Infinity : undefined,
      dismissible: !isPendingNotification(notification),
    },
  )
}
