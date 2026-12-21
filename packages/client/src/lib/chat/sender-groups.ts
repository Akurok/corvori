import { toDisplayName } from '@cv/core/utils/names'
import type { UIMessage } from 'ai'

import { isPendingMessage } from './messages'
import { isShellReportPart, isSubagentReportPart } from './parts'
import type { MessageRow } from './rows'
import type { MessageRecord, PartMetadata } from './types'

/** Identifies automated shell-job completion reports filed under an agent. */
function isAgentShellReport(
  message: UIMessage,
  record: MessageRecord | undefined,
) {
  return message.role === 'user'
    && record?.sender.type === 'agent'
    && message.parts.some(isShellReportPart)
}

/** Presents background shell reports as activity from their owning agent. */
export function messageDisplayRole(
  message: UIMessage,
  record: MessageRecord | undefined,
): UIMessage['role'] {
  return isAgentShellReport(message, record) ? 'assistant' : message.role
}

/** Context resets and join/leave notices divide the transcript. */
export function isTranscriptDivider(record: MessageRecord | undefined) {
  return record?.type === 'contextReset' || record?.type === 'presence'
}

/** Identifies rows rendered as full-width transcript dividers. */
export function isTranscriptDividerRow(row?: MessageRow) {
  return row?.kind === 'context-reset' || row?.kind === 'presence'
}

/** A report is an input to the parent turn and an inline event in its transcript. */
function joinsAssistantGroup(
  message: UIMessage,
  record: MessageRecord | undefined,
  previousKey: string | null,
) {
  return previousKey?.startsWith('assistant:agent:')
    && message.role === 'user'
    && record?.sender?.type === 'agent'
    && message.parts.length === 1
    && isSubagentReportPart(message.parts[0])
}

/** Identifies messages that can share a sender header. */
export function messageSenderKey(
  message: UIMessage,
  record: MessageRecord | undefined,
  previousKey: string | null = null,
): string | null {
  if (!record?.sender || record.type) return null
  // Keep the recall control with the reply that used those excerpts.
  if (record.metadata?.recalledMemories?.length) return null
  if (joinsAssistantGroup(message, record, previousKey)) return previousKey
  const role = messageDisplayRole(message, record)
  const name = role === 'system' ? null : toDisplayName(record.senderName)
  return `${role}:${record.sender.type}:${record.sender.id}:${name ?? ''}`
}

type FooterDurationOptions = {
  ids: string[]
  getMessage: (id: string) => UIMessage | null
  getMetadata: (id: string) => MessageRecord | undefined
  getPartMetadata: (id: string) => PartMetadata | undefined
  groupBySender: boolean
}

export type SenderGroupFooter = {
  /** Message the footer acts on (differs from the tail row when a report trails). */
  messageId: string
  duration?: number
  actions?: boolean
  pending?: true
}

function hasGroupActions(
  message: UIMessage,
  record: MessageRecord | undefined,
) {
  if (!record?.sender || record.type) return false
  const role = messageDisplayRole(message, record)
  return role === 'user' || role === 'assistant'
}

/** Places duration and quick actions at the sender group's tail. */
export function senderGroupFooters({
  ids,
  getMessage,
  getMetadata,
  getPartMetadata,
  groupBySender,
}: FooterDurationOptions): Map<string, SenderGroupFooter> {
  const footers = new Map<string, SenderGroupFooter>()
  let previousKey: string | null = null
  let tailId: string | undefined
  let ownerId: string | undefined
  let ownerMessage: UIMessage | undefined
  let ownerRecord: MessageRecord | undefined
  let duration = 0
  let pending = false

  const finishGroup = () => {
    if (!tailId || !ownerId || !ownerMessage) return
    const actions = hasGroupActions(ownerMessage, ownerRecord)
    const totalDuration = duration > 0 ? duration : undefined
    if (!actions && totalDuration === undefined) return
    footers.set(tailId, {
      messageId: ownerId,
      ...(totalDuration !== undefined && { duration: totalDuration }),
      ...(actions && { actions: true }),
      ...(pending && { pending: true }),
    })
  }

  for (const id of ids) {
    const message = getMessage(id)
    if (!message) continue
    const record = getMetadata(id)
    if (isTranscriptDivider(record)) previousKey = null
    if (record?.hidden) continue

    const key = messageSenderKey(message, record, previousKey)
    const grouped = groupBySender && key !== null && key === previousKey
    if (!grouped) {
      finishGroup()
      tailId = undefined
      ownerId = undefined
      ownerMessage = undefined
      ownerRecord = undefined
      duration = 0
      pending = false
    }
    previousKey = key
    tailId = id
    const inlineReport = grouped && joinsAssistantGroup(message, record, key)
    if (!inlineReport && !isAgentShellReport(message, record)) {
      ownerId = id
      ownerMessage = message
      ownerRecord = record
    }
    if (messageDisplayRole(message, record) === 'assistant') {
      duration += Math.max(0, getPartMetadata(id)?.duration ?? 0)
    }
    pending ||= isPendingMessage(message)
  }

  finishGroup()
  return footers
}
