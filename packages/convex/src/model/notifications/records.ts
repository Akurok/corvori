import { approvalSummary } from '@cv/core/approval-presentation'
import { MAX_NOTIFICATION_PREVIEW_CHARS, MAX_READ_NOTIFICATIONS, MAX_UNREAD_NOTIFICATIONS } from '@cv/core/limits'
import type { AskToolInput } from '@cv/core/types'
import { isPendingAskPart } from '@cv/core/utils/ask'
import { isReviewableToolApproval } from '@cv/core/utils/tool-parts'

import { internal } from '../../_generated/api'
import type { Doc, Id } from '../../_generated/dataModel'
import type { MutationCtx } from '../../_generated/server'
import { error } from '../../errors'
import type { AuthMutationCtx, AuthQueryCtx } from '../../functions'
import type { ShellRetryReview } from '../../lib/tool/shellRetryApproval'
import type { NotificationApproval, NotificationApprovalAction, NotificationKind, NotificationRequest, NotificationStatus } from '../../validators/notifications'
import { getProcessingSegmentRow } from '../messageContents'
import * as ApprovalNotifications from './approvals'
import { hasRequest, settleRequest } from './requests'
import { insertUnreadNotification, isOrdinaryUnread, NOTIFICATION_PRUNE_BATCH_SIZE, ordinaryNotifications, pruneReadNotifications, removeNotificationDocs, statusLimit } from './retention'

/** Denormalized activity snapshot persisted once per recipient. */
type NotificationEvent = {
  sessionId: Id<'sessions'>
  kind: NotificationKind
  actorName: string
  actorAvatarId?: Id<'avatars'>
  preview?: string
  sourceMessageId?: Id<'messages'>
  approval?: NotificationApproval
  request?: NotificationRequest
}

/** Bounds Markdown previews while preserving line breaks and indentation. */
export function notificationPreview(value: string, fallback: string): string {
  const markdown = value.replace(/^\s*\n/, '').trimEnd()
  return (markdown || fallback).slice(0, MAX_NOTIFICATION_PREVIEW_CHARS)
}

/** Extracts visible text parts into a bounded completion preview. */
export function notificationPreviewFromParts(
  parts: unknown[],
  fallback = 'Turn completed',
): string {
  const text = parts
    .flatMap((part) => {
      const typed = part as { type?: unknown; text?: unknown }
      return typed.type === 'text' && typeof typed.text === 'string'
        ? [typed.text]
        : []
    })
    .join('\n\n')
  return notificationPreview(text, fallback)
}

/** Notifies every session member except the human sender. */
export async function notifyUserMessage(
  ctx: MutationCtx,
  args: {
    sessionId: Id<'sessions'>
    senderId: Id<'users'>
    members?: Doc<'userSessions'>[]
    sessionTitle?: string
    actorName: string
    actorAvatarId?: Id<'avatars'>
    preview: string
    sourceMessageId: Id<'messages'>
  },
) {
  await fanOut(
    ctx,
    {
      sessionId: args.sessionId,
      kind: 'user_message',
      actorName: args.actorName,
      actorAvatarId: args.actorAvatarId,
      preview: notificationPreview(args.preview, 'Sent a message'),
      sourceMessageId: args.sourceMessageId,
    },
    {
      excludedUserId: args.senderId,
      members: args.members,
      sessionTitle: args.sessionTitle,
    },
  )
}

/** Notifies every member about visible root session agent activity. */
export async function notifyAgentEvent(
  ctx: MutationCtx,
  args: {
    sessionId: Id<'sessions'>
    agentId: Id<'agents'>
    kind: Exclude<NotificationKind, 'user_message'>
    preview?: string
    sourceMessageId?: Id<'messages'>
    approval?: NotificationApproval
    request?: NotificationRequest
  },
) {
  const [session, agent] = await Promise.all([
    ctx.db.get(args.sessionId),
    ctx.db.get(args.agentId),
  ])
  if (!session || session.parent || !agent) return

  await fanOut(ctx, {
    sessionId: args.sessionId,
    kind: args.kind,
    actorName: agent.name,
    actorAvatarId: agent.avatarId,
    preview: args.preview,
    sourceMessageId: args.sourceMessageId,
    approval: args.approval,
    request: args.request,
  })
}

/** Creates an independent, described notification for each pending tool call. */
export async function notifyToolApprovals(
  ctx: MutationCtx,
  stream: Doc<'streams'>,
  sessionId: Id<'sessions'>,
) {
  const row = await getProcessingSegmentRow(ctx, stream)
  const messageId = stream.state.processingMessageId
  if (!row || !messageId) return

  for (const part of row.parts) {
    if (!isReviewableToolApproval(part)) continue
    const call = part as typeof part & {
      toolCallId?: string
      input?: unknown
      approval?: { id?: string }
      approvalRetryReview?: ShellRetryReview
    }
    if (!call.toolCallId || !call.approval?.id) continue
    await notifyAgentEvent(ctx, {
      sessionId,
      agentId: stream.agentId,
      kind: 'approval_required',
      sourceMessageId: messageId,
      preview: notificationPreview(
        approvalSummary(call.type.slice(5), call.input, call.approvalRetryReview?.stage),
        'Approval required',
      ),
      request: {
        streamId: stream._id,
        messageId,
        contentId: row._id,
        toolCallId: call.toolCallId,
      },
      approval: {
        streamId: stream._id,
        messageId,
        contentId: row._id,
        toolCallId: call.toolCallId,
        approvalId: call.approval.id,
      },
    })
  }
}

/** Creates one durable notification for each pending question invocation. */
export async function notifyQuestions(
  ctx: MutationCtx,
  stream: Doc<'streams'>,
  sessionId: Id<'sessions'>,
) {
  const row = await getProcessingSegmentRow(ctx, stream)
  const messageId = stream.state.processingMessageId
  if (!row || !messageId) return
  for (const part of row.parts) {
    if (!isPendingAskPart(part)) continue
    await notifyAgentEvent(ctx, {
      sessionId,
      agentId: stream.agentId,
      kind: 'input_required',
      sourceMessageId: messageId,
      preview: questionPreview(part.input),
      request: {
        streamId: stream._id,
        messageId,
        contentId: row._id,
        toolCallId: part.toolCallId,
      },
    })
  }
}

/** Keeps the question count visible even when the first question is long. */
function questionPreview(input: AskToolInput) {
  const questions = Array.isArray(input?.questions) ? input.questions : []
  const first = questions[0]?.question
  const preview = notificationPreview(
    typeof first === 'string' ? first : '',
    'Answer needed',
  )
  const suffix = questions.length > 1 ? ` (${questions.length} questions)` : ''
  return (
    preview.slice(0, MAX_NOTIFICATION_PREVIEW_CHARS - suffix.length) + suffix
  )
}

/** Persists one notification snapshot for each eligible session member. */
async function fanOut(
  ctx: MutationCtx,
  event: NotificationEvent,
  options?: {
    excludedUserId?: Id<'users'>
    members?: Doc<'userSessions'>[]
    sessionTitle?: string
  },
) {
  const sessionTitle = options?.sessionTitle
    ?? (await resolveSessionTitle(ctx, event.sessionId))
  if (sessionTitle === null) return

  const members = options?.members
    ?? (await ctx.db
      .query('userSessions')
      .withIndex('by_sessionId', (q) => q.eq('sessionId', event.sessionId))
      .collect())

  const recipients = members.filter(
    (member) => member.userId !== options?.excludedUserId,
  )
  if (recipients.length === 0) return

  const deliver = async (member: Doc<'userSessions'>) => {
    const duplicate = event.request
      && (await hasRequest(ctx, member.userId, event.request))
    if (duplicate) return
    await insertUnreadNotification(ctx, {
      recipientId: member.userId,
      sessionId: event.sessionId,
      kind: event.kind,
      sessionTitle,
      actorName: event.actorName,
      actorAvatarId: event.actorAvatarId,
      preview: event.preview,
      sourceMessageId: event.sourceMessageId,
      approval: event.approval,
      request: event.request,
      requestState: event.request ? 'pending' : undefined,
      attention: event.request ? true : undefined,
    })
  }

  if (event.request) {
    for (const member of recipients) await deliver(member)
    return
  }
  await Promise.all(recipients.map(deliver))
}

async function resolveSessionTitle(
  ctx: MutationCtx,
  sessionId: Id<'sessions'>,
) {
  const session = await ctx.db.get(sessionId)
  if (!session) return null
  return session.title || session.firstMessagePreview || 'New chat'
}

type TaskNotice =
  & Pick<
    Doc<'notifications'>,
    'recipientId' | 'sessionId' | 'sessionTitle' | 'actorName' | 'preview'
  >
  & {
    kind: 'task_failed' | 'task_succeeded'
    taskRunId: Id<'scheduledTaskRuns'>
  }

export async function notifyTaskOutcome(ctx: MutationCtx, event: TaskNotice) {
  await insertUnreadNotification(ctx, event)
}

/** Lists the current user's newest notifications for one inbox status. */
export async function list(
  ctx: AuthQueryCtx,
  { status }: { status: NotificationStatus },
) {
  const ordinary = await ordinaryNotifications(ctx, ctx.userId, status).take(
    statusLimit(status),
  )
  return Promise.all(
    ordinary.map((row) => ApprovalNotifications.withApprovalActions(ctx, row)),
  )
}

/** Responds to the owned notification and records read state in one transaction. */
export async function respondApproval(
  ctx: AuthMutationCtx,
  {
    notificationId,
    action,
  }: {
    notificationId: Id<'notifications'>
    action: NotificationApprovalAction
  },
) {
  const notification = await requireOwned(ctx, notificationId)
  const status = await ApprovalNotifications.respondApproval(
    ctx,
    notification,
    action,
  )
  if (status === 'stale' && notification.request) {
    const stream = await ctx.db.get(notification.request.streamId)
    const expired = stream && stream.leaseExpiresAt < Date.now()
    await settleRequest(
      ctx,
      notification.request,
      expired ? 'expired' : 'unavailable',
    )
  }
  // Settlement moves protected requests to history and may evict the row.
  if (!notification.attention) await markRead(ctx, { notificationId })
  return status
}

/** Marks one owned notification as read and enforces read retention. */
export async function markRead(
  ctx: AuthMutationCtx,
  { notificationId }: { notificationId: Id<'notifications'> },
) {
  const notification = await requireOwned(ctx, notificationId)
  if (!isOrdinaryUnread(notification)) return
  await markNotificationsRead(ctx, [notification])
}

/** Marks a bounded set of owned notifications as read. */
export async function markManyRead(
  ctx: AuthMutationCtx,
  { notificationIds }: { notificationIds: Id<'notifications'>[] },
) {
  const rows: Doc<'notifications'>[] = []
  for (const notificationId of new Set(
    notificationIds.slice(0, MAX_UNREAD_NOTIFICATIONS),
  )) {
    const notification = await ctx.db.get(notificationId)
    if (
      notification?.recipientId === ctx.userId
      && isOrdinaryUnread(notification)
    ) {
      rows.push(notification)
    }
  }
  await markNotificationsRead(ctx, rows)
}

/** Marks every unread notification for the current user as read. */
export async function markAllRead(ctx: AuthMutationCtx) {
  const cap = MAX_UNREAD_NOTIFICATIONS + NOTIFICATION_PRUNE_BATCH_SIZE
  const rows = await ordinaryNotifications(ctx, ctx.userId, 'unread').take(cap)
  const kept = rows.slice(0, MAX_READ_NOTIFICATIONS)
  const overflow = rows.slice(MAX_READ_NOTIFICATIONS)
  if (overflow.length > 0) await removeNotificationDocs(ctx, overflow)
  if (kept.length > 0) await markNotificationsRead(ctx, kept)
  if (rows.length === cap) {
    await ctx.scheduler.runAfter(0, internal.notifications._pruneRecipient, {
      recipientId: ctx.userId,
      status: 'unread',
      maxKeep: 0,
    })
  }
}

/** Marks the current user's unread notifications for one session as read. */
export async function markSessionRead(
  ctx: AuthMutationCtx,
  { sessionId }: { sessionId: Id<'sessions'> },
) {
  const rows = await forRecipientSession(ctx, ctx.userId, sessionId)
  await markNotificationsRead(ctx, rows.filter(isOrdinaryUnread))
}

/** Deletes notifications observed while their session was already focused. */
export async function discardSession(
  ctx: AuthMutationCtx,
  { sessionId }: { sessionId: Id<'sessions'> },
) {
  const rows = await forRecipientSession(ctx, ctx.userId, sessionId)
  await deleteNotifications(
    ctx,
    rows.filter((row) => isOrdinaryUnread(row) && !row.taskRunId),
  )
}

async function markNotificationsRead(
  ctx: AuthMutationCtx,
  rows: Doc<'notifications'>[],
) {
  if (rows.length === 0) return
  const readAt = Date.now()
  await Promise.all(
    rows.map((row) => ctx.db.patch(row._id, { status: 'read', readAt })),
  )
  await pruneReadNotifications(ctx, ctx.userId)
}

/** Clears the current user's read notification history. */
export async function clearRead(ctx: AuthMutationCtx) {
  const cap = MAX_READ_NOTIFICATIONS + NOTIFICATION_PRUNE_BATCH_SIZE
  const rows = await ordinaryNotifications(ctx, ctx.userId, 'read').take(cap)
  await removeNotificationDocs(ctx, rows)
  if (rows.length === cap) {
    await ctx.scheduler.runAfter(0, internal.notifications._pruneRecipient, {
      recipientId: ctx.userId,
      status: 'read',
      maxKeep: 0,
    })
  }
}

/** Removes session activity while keeping task outcomes accessible from run history. */
export async function removeForSession(
  ctx: MutationCtx,
  sessionId: Id<'sessions'>,
) {
  const rows = await ctx.db
    .query('notifications')
    .withIndex('by_sessionId', (q) => q.eq('sessionId', sessionId))
    .collect()
  await deleteNotifications(
    ctx,
    rows.filter((row) => !row.taskRunId),
  )
}

/** Removes a former member's notifications for one session. */
export async function removeForMembership(
  ctx: MutationCtx,
  recipientId: Id<'users'>,
  sessionId: Id<'sessions'>,
) {
  const rows = await forRecipientSession(ctx, recipientId, sessionId)
  await deleteNotifications(ctx, rows)
}

async function deleteNotifications(
  ctx: MutationCtx,
  rows: Doc<'notifications'>[],
) {
  await removeNotificationDocs(ctx, rows)
}

/** Resolves a notification without revealing another user's rows. */
async function requireOwned(
  ctx: AuthMutationCtx,
  notificationId: Id<'notifications'>,
): Promise<Doc<'notifications'>> {
  const notification = await ctx.db.get(notificationId)
  if (!notification || notification.recipientId !== ctx.userId) {
    error('Not found', 404)
  }
  return notification
}

function forRecipientSession(
  ctx: MutationCtx,
  recipientId: Id<'users'>,
  sessionId: Id<'sessions'>,
) {
  return ctx.db
    .query('notifications')
    .withIndex('by_recipientId_sessionId',
      (q) => q.eq('recipientId', recipientId).eq('sessionId', sessionId))
    .collect()
}
