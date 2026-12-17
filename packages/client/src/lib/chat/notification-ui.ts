import type { api } from '@cv/convex/_generated/api'
import { APP_ID } from '@cv/core/const'
import { approvalReviewKey } from '@cv/core/notification-actions'
import type { FunctionReturnType } from 'convex/server'

export type NotificationItem = FunctionReturnType<
  typeof api.notifications.list
>[number]

/** Formats the body shared by toast and desktop surfaces. */
export function notificationBody(notification: NotificationItem): string {
  switch (notification.kind) {
    case 'approval_required':
      return notification.approval?.description ?? (
        isPendingNotification(notification)
          ? `${notification.actorName} needs your approval`
          : 'Approval request'
      )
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

/** Links only pending approvals to a specific invocation in its own session. */
export function notificationApprovalTarget(notification: NotificationItem) {
  const { approval } = notification
  if (!approval || !isPendingNotification(notification)) return undefined
  return {
    sessionId: approval.sessionId ?? notification.sessionId,
    key: approvalReviewKey(approval.toolCallId, approval.approvalId),
  }
}

export const OUTSIDE_SANDBOX_LABEL = 'Run outside the sandbox'

export function notificationRequestLabel(notification: NotificationItem) {
  if (notification.requestState === 'expired') return 'Expired'
  if (!isPendingNotification(notification)) return undefined
  if (notification.kind !== 'approval_required') return 'Answer needed'
  if (notification.approval?.outsideSandbox) return OUTSIDE_SANDBOX_LABEL
  if (notification.approval?.description) return 'Approval needed'
}
