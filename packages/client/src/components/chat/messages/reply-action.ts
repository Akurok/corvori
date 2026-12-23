import { useAccountId } from '@/hooks/account-scope'
import { useActiveSession } from '@/hooks/chat/session'
import type { MessageRecord } from '@/lib/chat'
import { addReplyTarget, canReplyTo, replyTargetFor } from '@/lib/chat/reply-target-store'
import type { GroupAddress } from '@/lib/chat/work-layout'
import { toast } from '@/lib/notifications'
import type { ReplySelection } from '@cv/convex/validators/messages'
import { MAX_REPLY_REFERENCES } from '@cv/core/reply-quote'
import type { UIMessage } from 'ai'

/** Starts a reply to the message, or is undefined when it can't be quoted. */
export function useReplyAction(
  message: UIMessage,
  record: MessageRecord | undefined,
  scope?: GroupAddress | null,
  selection?: ReplySelection,
) {
  const userId = useAccountId()
  const session = useActiveSession()

  // Sub-agent sessions have no composer to reply from
  if (!session || session.parent) return undefined
  if (!canReplyTo(message, record)) return undefined
  const target = replyTargetFor(message, record, scope, selection)
  if (!target) return undefined

  return () => {
    if (!addReplyTarget(userId, session._id, target)) {
      toast.info(`A message can reference up to ${MAX_REPLY_REFERENCES} replies or quotes.`)
    }
  }
}
