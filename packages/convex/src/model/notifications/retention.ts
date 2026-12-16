import { MAX_READ_NOTIFICATIONS, MAX_UNREAD_NOTIFICATIONS } from '@cv/core/limits'

import { internal } from '../../_generated/api'
import type { Doc, Id } from '../../_generated/dataModel'
import type { MutationCtx, QueryCtx } from '../../_generated/server'
import type { NotificationStatus } from '../../validators/notifications'
import { removeIfUnreferenced } from '../avatars'

export const NOTIFICATION_PRUNE_BATCH_SIZE = 64
const RETENTION_USER_PAGE_SIZE = 16

export async function removeNotificationDocs(
  ctx: MutationCtx,
  rows: Doc<'notifications'>[],
) {
  if (rows.length === 0) return
  const avatarIds = new Set<Id<'avatars'>>()
  await Promise.all(
    rows.map((row) => {
      if (row.actorAvatarId) avatarIds.add(row.actorAvatarId)
      return ctx.db.delete(row._id)
    }),
  )
  for (const avatarId of avatarIds) await removeIfUnreferenced(ctx, avatarId)
}

export function statusLimit(status: NotificationStatus) {
  return status === 'unread' ? MAX_UNREAD_NOTIFICATIONS : MAX_READ_NOTIFICATIONS
}

/** Orders ordinary inbox entries by read time and then creation time. */
export function ordinaryNotifications(
  ctx: MutationCtx | QueryCtx,
  recipientId: Id<'users'>,
  status: NotificationStatus,
  order: 'asc' | 'desc' = 'desc',
) {
  return ctx.db
    .query('notifications')
    .withIndex('by_recipient_status_attention_readAt', (q) =>
      q
        .eq('recipientId', recipientId)
        .eq('status', status)
        .eq('attention', undefined))
    .order(order)
}

/** Trims ordinary notifications for one recipient in bounded batches. */
export async function pruneOrdinaryNotifications(
  ctx: MutationCtx,
  recipientId: Id<'users'>,
  status: NotificationStatus,
  maxKeep = statusLimit(status),
) {
  const limit = Math.max(0, maxKeep)
  const cap = limit + NOTIFICATION_PRUNE_BATCH_SIZE
  const rows = await ordinaryNotifications(ctx, recipientId, status).take(cap)
  const excess = rows.slice(limit)
  if (excess.length === 0) return 0

  await removeNotificationDocs(ctx, excess)
  if (rows.length === cap) {
    await ctx.scheduler.runAfter(0, internal.notifications._pruneRecipient, {
      recipientId,
      status,
      maxKeep: limit,
    })
  }
  return excess.length
}

/** Retains the newest ordinary read entries after a read or request settlement. */
export async function pruneReadNotifications(
  ctx: MutationCtx,
  recipientId: Id<'users'>,
) {
  await pruneOrdinaryNotifications(ctx, recipientId, 'read')
}

/** Retains the newest ordinary unread entries in the background. */
export async function pruneUnreadNotifications(
  ctx: MutationCtx,
  recipientId: Id<'users'>,
) {
  await pruneOrdinaryNotifications(ctx, recipientId, 'unread')
}

/** Paginates users and trims excess ordinary unread and read notifications. */
export async function pruneRetentionBatch(
  ctx: MutationCtx,
  { cursor }: { cursor?: string | null },
) {
  const page = await ctx.db.query('users').paginate({
    cursor: cursor ?? null,
    numItems: RETENTION_USER_PAGE_SIZE,
  })
  for (const user of page.page) {
    await pruneUnreadNotifications(ctx, user._id)
    await pruneReadNotifications(ctx, user._id)
  }
  if (!page.isDone) {
    await ctx.scheduler.runAfter(0, internal.notifications._pruneRetention, {
      cursor: page.continueCursor,
    })
  }
}

type NewNotification = Omit<Doc<'notifications'>, '_id' | '_creationTime' | 'status'>

/**
 * Inserts an unread notification without contending on per-recipient counters
 * or inline eviction. Reads take at most `MAX_UNREAD_NOTIFICATIONS` and
 * background retention trims overflow.
 */
export async function insertUnreadNotification(
  ctx: MutationCtx,
  notification: NewNotification,
) {
  await ctx.db.insert('notifications', { ...notification, status: 'unread' })
}

export function isOrdinaryUnread(row: Doc<'notifications'>) {
  return row.status === 'unread' && !row.attention
}
