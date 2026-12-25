import { APP_ID } from './const'

export const NOTIFICATION_ACTION = `${APP_ID}:notification-action`
export const NOTIFICATION_ACTION_ACK = `${APP_ID}:notification-action-ack`
export const NOTIFICATION_ACTION_CACHE = `${APP_ID}-notification-actions-v3`

export type NotificationApprovalTarget = {
  sessionId: string
  key: string
}

export const APPROVAL_REVIEW_PARAM = 'approval'

export function approvalReviewKey(toolCallId: string, approvalId: string) {
  return JSON.stringify([toolCallId, approvalId])
}

export type NotificationWorkerAction = {
  type: typeof NOTIFICATION_ACTION
  action: 'read' | 'show'
  userId: string
  notificationId: string
  sessionId?: string
  taskRunId?: string
  documentId?: string
  requestId?: string
  approvalTarget?: NotificationApprovalTarget
}

export function taskRunPath(runId: string) {
  return '/tasks/runs/' + encodeURIComponent(runId)
}

/** Opens a task result even if its original session has since been deleted. */
export function notificationPath(
  sessionId: string,
  taskRunId?: string,
  approval?: NotificationApprovalTarget,
  documentId?: string,
) {
  if (approval) {
    const params = new URLSearchParams({ id: approval.sessionId })
    params.set(APPROVAL_REVIEW_PARAM, approval.key)
    return '/?' + params
  }
  if (documentId) {
    return '/documents/' + encodeURIComponent(documentId) + '?agent='
      + encodeURIComponent(sessionId)
  }
  return taskRunId
    ? taskRunPath(taskRunId)
    : '/?id=' + encodeURIComponent(sessionId)
}
