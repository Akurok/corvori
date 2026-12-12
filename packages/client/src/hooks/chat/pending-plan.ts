import type { Message } from '@/lib/chat/messages'
import { needsPendingPlan, type PendingPlan } from '@/lib/chat/presented-plan'
import { api } from '@cv/convex/_generated/api'
import type { Id } from '@cv/convex/_generated/dataModel'
import { useQuery } from 'convex/react'
import { useMemo } from 'react'

/** Watches the current draft while the transcript has an unsettled presentation. */
export function usePendingPlan(
  sessionId: Id<'sessions'> | undefined,
  messages: Message[],
): PendingPlan | undefined {
  const active = messages.find(({ status, parts }) =>
    status === 'processing' && parts.some(needsPendingPlan)
  )
  const messageId = active?.id
  const content = useQuery(
    api.plans.get,
    sessionId && messageId ? { sessionId } : 'skip',
  )?.content
  return useMemo(
    () => messageId && content?.trim() ? { messageId, content } : undefined,
    [messageId, content],
  )
}
