import type { NotificationItem } from '@/lib/chat/notification-ui'
import type { Id } from '@cv/convex/_generated/dataModel'
import type { ConvexReactClient } from 'convex/react'
import { type FunctionReference, getFunctionName } from 'convex/server'

import { navigationTask } from './fixtures/navigation-task'

let items: NotificationItem[] = JSON.parse(
  localStorage.getItem('fixture:notifications') ?? '[]',
)
const listeners = new Set<() => void>()
const cache = new Map<string, unknown>()

function update() {
  localStorage.setItem('fixture:notifications', JSON.stringify(items))
  cache.clear()
  for (const listener of listeners) listener()
}

export function addApproval(file = false, sessionId = 'approval-chat') {
  items = [
    ...items,
    {
      _id: `notification_${items.length}`,
      _creationTime: Date.now(),
      recipientId: 'user',
      sessionId,
      sessionTitle:
        sessionId === 'approval-chat'
          ? 'Lifecycle regression tests'
          : 'Other session',
      actorName: 'Ada',
      kind: 'approval_required',
      status: 'unread',
      preview: file ? 'write_file: `../shared/server.ts`' : undefined,
      approval: {
        streamId: 'stream',
        messageId: 'message',
        contentId: 'content',
        toolCallId: `call_${items.length}`,
        approvalId: `approval_${items.length}`,
        sessionId: file ? 'approval-child' : sessionId,
        description: file ? undefined : 'Start the local sidecar test server',
        outsideSandbox: !file,
      },
      requestState: 'pending',
      attention: true,
      request: {
        streamId: 'stream',
        messageId: 'message',
        contentId: 'content',
        toolCallId: `call_${items.length}`,
      },
    } as NotificationItem,
  ]
  update()
}

export const notificationControls = {
  settleNewest: () => {
    const newest = [...items]
      .reverse()
      .find((item) => item.requestState === 'pending')
    items = items.map((item) =>
      item === newest
        ? {
            ...item,
            requestState: 'handled',
            attention: undefined,
            status: 'read',
          }
        : item,
    )
    update()
  },
  settle: () => {
    items = items.map((item) => ({
      ...item,
      requestState: 'handled',
      attention: undefined,
      status: 'read',
    }))
    update()
  },
}

const client = {
  watchQuery(
    reference: FunctionReference<'query'>,
    args: Record<string, unknown>,
  ) {
    const name = getFunctionName(reference)
    const key = `${name}:${JSON.stringify(args)}`
    return {
      onUpdate(listener: () => void) {
        listeners.add(listener)
        return () => listeners.delete(listener)
      },
      localQueryResult() {
        if (!cache.has(key)) {
          cache.set(key, queryResult(name, args))
        }
        return cache.get(key)
      },
      localQueryLogs: () => [],
      journal: () => undefined,
    }
  },
  async mutation(
    reference: FunctionReference<'mutation'>,
    args: Record<string, unknown>,
  ) {
    const name = getFunctionName(reference)
    if (name === 'notifications:markRead' || name === 'notifications:markManyRead') {
      const ids = name === 'notifications:markRead'
        ? [args.notificationId]
        : args.notificationIds as string[]
      items = items.map((item) => {
        if (!ids.includes(item._id)) return item
        if (name === 'notifications:markManyRead' && item.requestState === 'pending')
          return { ...item, viewed: true }
        return item.attention ? item : { ...item, status: 'read' }
      })
    }
    if (
      name === 'notifications:markAllRead' ||
      name === 'notifications:markSessionRead'
    ) {
      items = items.map((item) => {
        if (name === 'notifications:markSessionRead') {
          if (item.sessionId !== args.sessionId && item.approval?.sessionId !== args.sessionId)
            return item
          if (item.requestState === 'pending') return { ...item, viewed: true }
        }
        return item.attention ? item : { ...item, status: 'read' }
      })
    }
    if (name === 'notifications:discardSession') {
      items = items.filter(
        (item) =>
          item.attention ||
          item.status !== 'unread' ||
          item.sessionId !== args.sessionId,
      )
    }
    if (name === 'notifications:acknowledge') {
      items = items.map((item) =>
        item._id === args.notificationId && item.requestState === 'expired'
          ? { ...item, attention: undefined, status: 'read' }
          : item,
      )
    }
    if (name === 'notifications:clearRead') {
      items = items.filter((item) => item.status !== 'read')
    }
    update()
  },
}

export const notificationsClient = client as unknown as ConvexReactClient

function queryResult(name: string, args: Record<string, unknown>) {
  if (name === 'scheduledTasks:runDestination') {
    return args.runId === 'removed-run' ? { taskId: navigationTask._id } : null
  }
  if (name === 'scheduledTasks:get') return navigationTask
  if (name === 'scheduledTasks:history') {
    return { page: [], isDone: true, continueCursor: '' }
  }
  if (name === 'notifications:list') {
    return items.filter(
      (item) => !item.attention && item.status === args.status,
    )
  }
  if (name === 'notifications:summary') {
    const attention = items.filter((item) => item.attention)
    const pending = attention.filter((item) => item.requestState === 'pending')
    const unviewed = pending.filter((item) => !item.viewed)
    return {
      attentionCount: attention.length,
      pendingCount: pending.length,
      unviewedPendingIds: unviewed.map((item) => item._id),
      recent: unviewed.reverse().slice(0, 100),
    }
  }
  if (name === 'notifications:pendingPage') {
    const { cursor, numItems } = args.paginationOpts as {
      cursor: string | null
      numItems: number
    }
    const start = Number(cursor ?? 0)
    const rows = items.filter(
      (item) => item.attention && item.requestState === args.state,
    )
    return {
      page: rows.slice(start, start + numItems),
      isDone: start + numItems >= rows.length,
      continueCursor: String(start + numItems),
    }
  }
  return null
}

window.addEventListener('storage', (event) => {
  if (event.key === 'fixture:notifications') {
    items = JSON.parse(event.newValue ?? '[]')
    cache.clear()
    for (const listener of listeners) listener()
  }
})

export function addQuestion() {
  addApproval()
  items = items.map((item, index) =>
    index === items.length - 1
      ? {
          ...item,
          kind: 'input_required',
          preview: 'Which deployment target?',
          approval: undefined,
        }
      : item,
  )
  update()
}

export function expireRequests() {
  items = items.map((item) =>
    item.requestState === 'pending'
      ? {
          ...item,
          requestState: 'expired',
        }
      : item,
  )
  update()
}

export function addActivity(
  taskRunId?: NotificationItem['taskRunId'],
  preview = 'Finished the regression tests',
  page?: { _id: string; sessionId?: string; title: string },
) {
  addApproval()
  items = items.map((item, index) =>
    index === items.length - 1
      ? {
          ...item,
          kind: 'turn_completed',
          sessionId: (page?.sessionId ?? item.sessionId) as Id<'sessions'>,
          sessionTitle: page?.title ?? item.sessionTitle,
          documentId: page?._id as Id<'documents'> | undefined,
          taskRunId,
          preview,
          approval: undefined,
          request: undefined,
          requestState: undefined,
          attention: undefined,
        }
      : item,
  )
  update()
}
