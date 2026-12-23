import type { MessageRole } from '@/lib/chat'
import { generateId } from '@/lib/utils'
import type { Doc } from '@cv/convex/_generated/dataModel'
import { minRole } from '@cv/convex/lib/roles'
import type { WindowMessage } from '@cv/convex/model/chat/queries'
import type { MessageExtra } from '@cv/convex/model/chat/types'
import * as ToolNames from '@cv/core/tool-names'
import { settleUnansweredToolPart } from '@cv/core/utils/tool-parts'
import type { FileUIPart, TextUIPart, UIMessage } from 'ai'
import { isReasoningUIPart, isTextUIPart, isToolUIPart } from './ui-parts'

import type { MessageStore } from './message-store'
import { isOptimisticMessageId } from './message-uploads'
import { groupPartsCached, isRenderablePartGroup, isToolInFlight } from './parts'
import type { MessageRecord, PartMetadata } from './types'

export type Message = UIMessage & { status: 'processing' | 'done' }

export type Messages = {
  messages: Message[]
  byId: Map<string, MessageRecord>
  partMetaById: Map<string, PartMetadata>
  summaryId?: string
}

type ConvertedEntry = {
  message: Message
  record: MessageRecord
  partMeta: PartMetadata
  isSummary: boolean
}

// Cache entries to avoid full history reconversions
const conversionCache = new WeakMap<WindowMessage, ConvertedEntry>()

function convertDoc(doc: WindowMessage): ConvertedEntry {
  const cached = conversionCache.get(doc)
  if (cached) return cached

  const parts = doc.segments.length === 1
    ? doc.segments[0].parts
    : doc.segments.flatMap((segment) => segment.parts)

  const message = {
    id: doc._id,
    role: doc.role,
    parts: parts as UIMessage['parts'],
    status: doc.status,
  } as Message

  const entry: ConvertedEntry = {
    message: doc.status === 'done' ? finalizeMessageParts(message) : message,
    record: {
      clientSendId: doc.clientSendId,
      _creationTime: doc._creationTime,
      position: doc.position,
      sender: doc.sender,
      senderName: doc.senderName,
      hasChanges: doc.hasChanges,
      type: doc.type,
      hidden: doc.hidden,
      extra: doc.extra,
      replyTo: doc.replyTo,
      replyQuotes: doc.replyQuotes,
      selectedVersion: doc.selectedVersion,
      versionCount: doc.versionCount,
      sizeBytes: doc.sizeBytes,
      segments: doc.segments.map((segment) => ({
        index: segment.segmentIndex,
        partCount: segment.parts.length,
        sizeBytes: segment.sizeBytes,
        linkPreviews: segment.linkPreviews,
      })),
      hasOlderSegments: doc.hasOlderSegments,
      hasNewerSegments: doc.hasNewerSegments,
      attachmentReplyCount: doc.attachmentReplyCount,
      metadata: pickMessageMetadata(doc.metadata),
    },
    partMeta: {
      duration: doc.metadata?.duration,
      toolErrors: doc.metadata?.toolErrors,
    },
    isSummary: doc.type === 'summary' && doc.status === 'done',
  }

  conversionCache.set(doc, entry)
  return entry
}

export function convertMessages(docs: WindowMessage[]): Messages {
  const messages: Message[] = []
  const byId = new Map<string, MessageRecord>()
  const partMetaById = new Map<string, PartMetadata>()
  let summaryId: string | undefined

  for (const doc of docs) {
    const { message, record, partMeta, isSummary } = convertDoc(doc)
    messages.push(message)
    byId.set(doc._id, record)
    partMetaById.set(doc._id, partMeta)
    if (isSummary) summaryId = doc._id
  }

  return { messages, byId, partMetaById, summaryId }
}

/** Narrows a record's `extra` payload to the shape owned by its type. */
export function messageExtra<T extends keyof MessageExtra>(
  record: MessageRecord | undefined,
  type: T,
): MessageExtra[T] | undefined {
  return record?.type === type ? (record.extra as MessageExtra[T]) : undefined
}

function pickMessageMetadata(
  metadata: Doc<'messages'>['metadata'],
): MessageRecord['metadata'] {
  if (!metadata) return undefined

  const result = {
    recalledMemories: metadata.recalledMemories,
    error: metadata.error,
    warnings: metadata.warnings,
    usage: metadata.usage,
  }

  if (
    result.recalledMemories === undefined
    && result.error === undefined
    && result.warnings === undefined
    && result.usage === undefined
  ) {
    return undefined
  }

  return result
}

export type BuildUIMessageProps = {
  content?: string | null
  files?: FileUIPart[] | null
  role?: MessageRole
}

export function buildUIMessage(props: BuildUIMessageProps = {}): UIMessage {
  const { content, files, role } = props
  return {
    id: generateId(),
    role: role ?? 'user',
    parts: [
      ...(files ?? []),
      { type: 'text', text: content?.trim() ?? '' } as TextUIPart,
    ],
  }
}

export function isMessageEmpty(message: UIMessage | null | undefined): boolean {
  if (!message) return true
  if (message.parts.length === 0) return true

  return message.parts.every((part) => {
    if (isTextUIPart(part)) {
      return !part.text || part.text.trim() === ''
    }
    if (isReasoningUIPart(part)) {
      const text = part.text
      return !text || text.trim() === ''
    }

    return false
  })
}

export function isMessageStreaming(
  message: UIMessage | null | undefined,
): boolean {
  if (!message) return false
  return message.parts.some(
    (part) => 'state' in part && part.state === 'streaming',
  )
}

export function isMessagePending(message: UIMessage): boolean {
  return (
    message.role !== 'system'
    && (message as { status?: string }).status === 'processing'
    && !hasVisibleMessageContent(message)
  )
}

export function hasVisibleMessageContent(message: UIMessage): boolean {
  return groupPartsCached(message.parts).some(isRenderablePartGroup)
}

/** Keeps assistant placeholders hidden until content or an error arrives. */
export function isVisibleMessage(
  message: UIMessage,
  record?: MessageRecord,
): boolean {
  if (message.role !== 'assistant') return true
  if (record?.metadata?.error) return true
  return hasVisibleMessageContent(message)
}

export function hasInFlightTool(message: UIMessage): boolean {
  return message.parts.some(
    (part) =>
      isToolUIPart(part)
      && part.type !== 'dynamic-tool'
      && isToolInFlight(part),
  )
}

/** The user whose `$ <command>` is still running at the tail, if any. */
export function runningShellSender(store: MessageStore): string | null {
  const ids = store.getIds()
  const messageId = ids[ids.length - 1]
  if (!messageId) return null

  const message = store.getMessage(messageId)
  if (message?.role !== 'user') return null

  const running = message.parts.some(
    (part) =>
      isToolUIPart(part)
      && part.type === ToolNames.SHELL_TOOL_PART_TYPE
      && isToolInFlight(part),
  )
  if (!running) return null

  const sender = store.getMessageMetadata(messageId)?.sender
  return sender?.type === 'user' ? sender.id : null
}

/** The part currently being streamed, if any. */
export function streamingPart(
  message: UIMessage,
): UIMessage['parts'][number] | undefined {
  return message.parts.find(
    (part) => 'state' in part && part.state === 'streaming',
  )
}

export function isStreamingReasoning(message: UIMessage): boolean {
  const part = streamingPart(message)
  return part !== undefined && isReasoningUIPart(part)
}

/** Used to detect stream inactivity without diffing whole parts. */
export function messageActivitySignature(message: UIMessage): string {
  return message.parts
    .map((part) => {
      if (isTextUIPart(part) || isReasoningUIPart(part)) return part.text.length
      if ('state' in part) return (part as { state?: string }).state ?? ''
      return part.type
    })
    .join('|')
}

const structureSignatures = new WeakMap<UIMessage['parts'], string>()

/**
 * Signature of a message's structure that intentionally ignores text growth.
 * It changes on structural transitions such as a part being added or a tool
 * changing state, which are the settle points where a row may legitimately
 * shrink, but stays stable while text/markdown merely streams in.
 */
export function messageStructureSignature(message: UIMessage): string {
  const cached = structureSignatures.get(message.parts)
  if (cached !== undefined) return cached

  const signature = message.parts
    .map((part) => {
      const state = 'state' in part
        ? ((part as { state?: string }).state ?? '')
        : ''
      return `${part.type}:${state}`
    })
    .join('|')
  structureSignatures.set(message.parts, signature)
  return signature
}

export function sanitizeMessages(messages: UIMessage[]): UIMessage[] {
  return messages.map(finalizeMessageParts).filter((m) => !isMessageEmpty(m))
}

/** Ensures there are no dangling streaming or unanswered parts in the message. */
export function finalizeMessageParts<T extends UIMessage>(message: T): T {
  const parts = message.parts.map((part) => {
    if ('state' in part && part.state === 'streaming') {
      return { ...part, state: 'done' }
    }
    return settleUnansweredToolPart(part)
  })
  return { ...message, parts: parts as UIMessage['parts'] }
}

const messageText = new WeakMap<UIMessage['parts'], { text: string; count: number }>()

function getMessageText(parts: UIMessage['parts']) {
  const cached = messageText.get(parts)
  if (cached) return cached

  let text = ''
  let count = 0
  for (const part of parts) {
    if (!isTextUIPart(part)) continue
    text += part.text
    count++
  }
  const result = { text, count }
  messageText.set(parts, result)
  return result
}

export function extractTextFromMessage(message: UIMessage): string {
  return getMessageText(message.parts).text
}

/** A message can be inline-edited when it is a single plain text part. */
export function isEditableMessage(message: UIMessage): boolean {
  return (
    !isOptimisticMessageId(message.id)
    && getMessageText(message.parts).count === 1
  )
}

/** Whether the current user may edit or delete this message. */
export function canMutateMessage(
  message: UIMessage,
  record: MessageRecord | undefined,
  session: Doc<'sessions'> | null,
  profile: Doc<'users'> | null,
): boolean {
  if (!session || !profile || isPendingMessage(message)) return false

  const isSessionOwner = session.ownerId === profile._id
  if (session.settings?.disabled && !isSessionOwner) return false

  if (isSessionOwner || minRole(profile.role, 'moderator')) return true
  // Join/leave notices are a session record, not their participant's message
  if (record?.type === 'presence' || record?.sender.type === 'archived') {
    return false
  }

  return record?.sender.type !== 'user' || record.sender.id === profile._id
}

/** Pending messages cannot participate in an edit or deletion. */
export function isPendingMessage(message: UIMessage): boolean {
  return (
    isOptimisticMessageId(message.id)
    || (message as { status?: string }).status === 'processing'
  )
}

/** Returns the id of the most recent user message only if it's editable. */
export function latestEditableUserMessageId(
  ids: string[],
  getMessage: (id: string) => UIMessage | null,
): string | null {
  for (let index = ids.length - 1; index >= 0; index--) {
    const message = getMessage(ids[index]!)
    if (!message || message.role !== 'user') continue
    return isEditableMessage(message) ? message.id : null
  }
  return null
}
