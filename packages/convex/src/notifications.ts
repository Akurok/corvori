import { paginationOptsValidator } from 'convex/server'
import { v } from 'convex/values'

import { internalMutation } from './_generated/server'
import { authMutation, authQuery } from './functions'
import * as Notifications from './model/notifications/records'
import * as Requests from './model/notifications/requests'
import * as Retention from './model/notifications/retention'
import { notificationApprovalActionValidator, notificationStatusValidator } from './validators/notifications'

export const respondApproval = authMutation({
  args: {
    notificationId: v.id('notifications'),
    action: notificationApprovalActionValidator,
  },
  handler: Notifications.respondApproval,
})

export const list = authQuery({
  args: { status: notificationStatusValidator },
  handler: Notifications.list,
})

export const markRead = authMutation({
  args: { notificationId: v.id('notifications') },
  handler: Notifications.markRead,
})

export const markManyRead = authMutation({
  args: {
    notificationIds: v.array(v.id('notifications')),
  },
  handler: Notifications.markManyRead,
})

export const markAllRead = authMutation({
  args: {},
  handler: Notifications.markAllRead,
})

export const markSessionRead = authMutation({
  args: { sessionId: v.id('sessions') },
  handler: Notifications.markSessionRead,
})

export const discardSession = authMutation({
  args: { sessionId: v.id('sessions') },
  handler: Notifications.discardSession,
})

export const clearRead = authMutation({
  args: {},
  handler: Notifications.clearRead,
})

export const pendingPage = authQuery({
  args: {
    paginationOpts: paginationOptsValidator,
    state: v.union(v.literal('pending'), v.literal('expired')),
  },
  handler: Requests.pendingPage,
})

export const summary = authQuery({
  args: {},
  handler: Requests.summary,
})

export const acknowledge = authMutation({
  args: { notificationId: v.id('notifications') },
  handler: Requests.acknowledge,
})

export const _pruneRecipient = internalMutation({
  args: {
    recipientId: v.id('users'),
    status: notificationStatusValidator,
    maxKeep: v.optional(v.number()),
  },
  handler: async (ctx, { recipientId, status, maxKeep }) => {
    await Retention.pruneOrdinaryNotifications(ctx, recipientId, status, maxKeep)
  },
})

export const _pruneRetention = internalMutation({
  args: { cursor: v.optional(v.union(v.string(), v.null())) },
  handler: Retention.pruneRetentionBatch,
})
