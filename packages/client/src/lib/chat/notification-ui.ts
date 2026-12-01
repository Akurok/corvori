import type { api } from '@cv/convex/_generated/api'
import { APP_ID } from '@cv/core/const'
import type { FunctionReturnType } from 'convex/server'

export type NotificationItem = FunctionReturnType<
  typeof api.notifications.list
>[number]

/** Formats the body shared by toast and desktop surfaces. */
export function notificationBody(notification: NotificationItem): string {
  switch (notification.kind) {
    case 'approval_required':
      return notification.preview || 'Approval required'
    case 'input_required':
      return (notification.preview || `${notification.actorName} has questions for you`) // prettier-ignore
    case 'task_succeeded':
      return notification.preview
        ? `Task completed\n\n${notification.preview}`
        : 'Task completed'
    case 'task_failed':
      return notification.preview
        ? `Task failed\n\n${notification.preview}`
        : 'Task failed'
    case 'turn_error':
      return `${notification.actorName}'s turn ended with an error`
    case 'turn_completed':
      return notification.preview || 'Turn completed'
    case 'user_message':
      return notification.preview || 'Sent a message'
  }
}

/** Returns the stable Sonner identifier for one notification. */
export function notificationToastId(notificationId: string) {
  return `notification:${notificationId}`
}

/** Returns the stable native notification tag for one notification. */
export function notificationTag(userId: string, notificationId: string) {
  return `${APP_ID}:${userId}:${notificationId}`
}

/** Identifies requests that must survive ordinary notification bookkeeping. */
export function isPendingNotification(notification: NotificationItem) {
  return notification.requestState === 'pending'
}

export function notificationRequestLabel(notification: NotificationItem) {
  if (notification.requestState === 'expired') return 'Expired'
  if (!isPendingNotification(notification)) return undefined
  return notification.kind === 'approval_required'
    ? 'Approval needed'
    : 'Answer needed'
}
