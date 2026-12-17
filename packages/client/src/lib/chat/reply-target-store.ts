import type { ReplySelection } from '@cv/convex/validators/messages'
import { attachmentReplyCount, attachmentReplyLabel, clipReplyQuote, MAX_REPLY_REFERENCES, quotableText, replySelectionText } from '@cv/core/reply-quote'
import type { UIMessage } from 'ai'
import { isTextUIPart } from './ui-parts'

import { composerDraftStore, updateComposerDraft } from './composer-draft-store'
import { isOptimisticMessageId } from './message-uploads'
import { segmentGroupsFor } from './rows'
import type { MessageRecord, ReplyTarget } from './types'
import type { GroupAddress } from './work-layout'

/** Reply references staged in the account's composer draft. */
const legacyTargets = new WeakMap<ReplyTarget, readonly ReplyTarget[]>()

export function getReplyTargets(userId: string, sessionId: string | undefined) {
  const draft = sessionId ? composerDraftStore(userId).read(sessionId) : undefined
  if (draft?.replyQuotes) return draft.replyQuotes
  if (!draft?.replyTo) return undefined

  const cached = legacyTargets.get(draft.replyTo)
  if (cached) return cached
  const targets = [draft.replyTo]
  legacyTargets.set(draft.replyTo, targets)
  return targets
}

export function setReplyTargets(
  userId: string,
  sessionId: string,
  next?: readonly ReplyTarget[],
) {
  updateComposerDraft(userId, sessionId, {
    replyQuotes: next?.length ? next : undefined,
    replyTo: undefined,
  })
}

function referenceKey({ target, selection }: ReplyTarget) {
  return JSON.stringify([target.id, target.part, selection])
}

export function addReplyTarget(userId: string, sessionId: string, target: ReplyTarget) {
  const current = getReplyTargets(userId, sessionId) ?? []
  const key = referenceKey(target)
  const index = current.findIndex((entry) => referenceKey(entry) === key)
  if (index >= 0) {
    setReplyTargets(userId, sessionId,
      current.map((entry, i) => i === index ? target : entry))
    return true
  }
  if (current.length >= MAX_REPLY_REFERENCES) return false
  setReplyTargets(userId, sessionId, [...current, target])
  return true
}

export function removeReplyTarget(
  userId: string,
  sessionId: string,
  target: ReplyTarget,
) {
  setReplyTargets(userId, sessionId,
    getReplyTargets(userId, sessionId)?.filter((entry) => entry !== target))
}

/** Whether a transcript message is a settled part of the conversation. */
export function canReplyTo(
  message: UIMessage,
  record: MessageRecord | undefined,
): record is MessageRecord {
  if (!record || record.type || record.hidden) return false
  if (isOptimisticMessageId(message.id)) return false
  return (message as { status?: string }).status !== 'processing'
}

/** Quotes the selected text block or the whole message when it only has files. */
export function replyTargetFor(
  message: UIMessage,
  record: MessageRecord,
  scope?: GroupAddress | null,
  selection?: ReplySelection,
): ReplyTarget | undefined {
  const selected = selection ? undefined : scopedReplyPart(message, record, scope)
  const part = selection?.excerpts[0]?.part ?? selected?.address
  const text = selection
    ? replySelectionText(selection.excerpts)
    : selected
    ? quotableText([selected.part], false)
    : attachmentReplyLabel(fileReplyCount(message, record))
  if (!text) return undefined

  return {
    target: {
      id: message.id as ReplyTarget['target']['id'],
      creationTime: record._creationTime,
      ...(part && { part }),
    },
    sender: record.sender,
    senderName: record.senderName,
    text: clipReplyQuote(text),
    ...(selection && { selection, plainText: true }),
  }
}

function fileReplyCount(message: UIMessage, record: MessageRecord): number {
  if (record.hasOlderSegments || record.hasNewerSegments) {
    return record.attachmentReplyCount ?? 0
  }
  return attachmentReplyCount([message.parts])
}

/** Resolves a scoped text block to its persistent segment and part indices. */
function scopedReplyPart(
  message: UIMessage,
  record: MessageRecord,
  scope: GroupAddress | null | undefined,
) {
  if (!scope) return undefined
  const slice = segmentGroupsFor(message, record).find(
    (slice) => slice.segmentIndex === scope.segmentIndex,
  )
  const group = slice?.groups[scope.groupIndex]
  if (group?.type !== 'single' || !isTextUIPart(group.part)) return undefined

  return {
    part: group.part,
    address: { segmentIndex: scope.segmentIndex, partIndex: group.index },
  }
}
