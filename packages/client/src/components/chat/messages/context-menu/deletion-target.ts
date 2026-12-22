import type { MessageRecord } from '@/lib/chat'
import { groupPartAddresses, isRenderablePartGroup } from '@/lib/chat/parts'
import type { MessageRow, SegmentGroups } from '@/lib/chat/rows'
import { isReasoningUIPart } from '@/lib/chat/ui-parts'
import type { DeleteMessageAttachmentArgs, DeleteMessagePartsArgs, DeleteMessagesFromArgs, DeleteWorkGroupArgs } from '@cv/convex/validators/messages'
import { isMessageContent, transcriptPartKey } from '@cv/core/transcript-parts'
import type { UIMessage } from 'ai'

import { highlightTargetForRow, type MessageHighlightValue } from '../message-highlight-context'
import { selectAttachmentDeletion } from './attachment-deletion'
import { type GroupScope, resolveMessageMenuScope } from './message-menu-state'

export type DeletionTarget =
  & {
    messageId: string
    label: string
    noun: string
    hasLaterParts?: boolean
  }
  & (
    | { kind: 'message' }
    | { kind: 'group'; messageIds: string[]; noteCount: number }
    | {
      kind: 'work'
      args: DeleteWorkGroupArgs
      from: NonNullable<DeleteMessagesFromArgs['from']>
      partial: boolean
    }
    | {
      kind: 'attachment'
      args: DeleteMessageAttachmentArgs
      lastContent: boolean
    }
    | {
      kind: 'block'
      lastContent?: boolean
      args: DeleteMessagePartsArgs & {
        expected: NonNullable<DeleteMessagePartsArgs['expected']>
      }
    }
  )

type TargetOptions = {
  message: UIMessage
  row: MessageRow
  record?: MessageRecord
  slices: SegmentGroups[]
  scope: GroupScope | null
  tile?: HTMLElement
}

export type DeletionSelection = {
  highlight: NonNullable<MessageHighlightValue['target']>
  deletion: DeletionTarget | null
}

export type DeletionResult = DeletionSelection & {
  wholeMessage?: DeletionSelection
}

/** Creates a whole-message deletion target with a full-message highlight. */
export function createWholeMessageSelection(
  messageId: string,
  record?: MessageRecord,
): DeletionSelection {
  return {
    highlight: { messageIds: new Set([messageId]) },
    deletion: {
      kind: 'message',
      messageId,
      label: record?.type === 'contextReset' ? 'Delete' : 'Delete Message',
      noun: record?.type ? 'block' : 'message',
    },
  }
}

/** Pairs a scoped deletion with Delete Message, or falls back when unavailable. */
export function withWholeMessage(
  selection: DeletionSelection,
  wholeMessage: DeletionSelection,
): DeletionResult {
  if (!selection.deletion) {
    return { ...wholeMessage, highlight: selection.highlight }
  }
  return { ...selection, wholeMessage }
}

/** Captures both the overlay and its destructive action from the same menu hit. */
export function resolveDeletionTarget({
  message,
  row,
  record,
  slices,
  scope,
  tile,
}: TargetOptions): DeletionResult {
  const messageId = message.id
  const wholeMessage = createWholeMessageSelection(messageId, record)
  const messageSelection: DeletionSelection = {
    highlight: highlightTargetForRow(messageId, null),
    deletion: wholeMessage.deletion,
  }

  const { slice, group, hasDistinctBlock } = resolveMessageMenuScope(
    message.parts,
    slices,
    scope,
  )

  function hasLaterParts(segmentIndex: number, groupIndex: number) {
    return (
      record?.hasNewerSegments
      || slices.some(
        (entry) =>
          entry.segmentIndex >= segmentIndex
          && entry.groups.some(
            (g, i) =>
              (entry.segmentIndex > segmentIndex || i > groupIndex)
              && isRenderablePartGroup(g),
          ),
      )
    )
  }

  if (tile) {
    const selected = selectAttachmentDeletion({
      tile,
      scope,
      slices,
      message,
      record,
    })
    const deletion: DeletionTarget | null = selected && scope && group?.type === 'files'
      ? {
        kind: 'attachment',
        messageId,
        label: 'Delete Attachment',
        noun: 'attachment',
        args: selected.args,
        lastContent: selected.isLastContent,
        hasLaterParts: selected.args.address.partIndex
            < group.startIndex + group.parts.length - 1
          || hasLaterParts(scope.segmentIndex, scope.groupIndex),
      }
      : null
    return withWholeMessage(
      { highlight: { attachment: tile }, deletion },
      wholeMessage,
    )
  }

  const isHeaderThought = (row.kind === 'header' || row.summary)
    && group?.type === 'single'
    && isReasoningUIPart(group.part)

  if (
    (hasDistinctBlock || isHeaderThought || row.kind === 'plan') && scope && group
    && slice
  ) {
    const addresses = groupPartAddresses(slice.segmentIndex, slice.parts, group)
    const deletion: DeletionTarget | null = record && addresses.length
      ? {
        kind: 'block',
        messageId,
        label: 'Delete Block',
        noun: 'block',
        args: {
          messageId: messageId as DeleteMessagePartsArgs['messageId'],
          addresses,
          expected: {
            version: record.selectedVersion,
            partCount: slice.parts.length,
            keys: addresses.map(({ partIndex }) =>
              transcriptPartKey(slice.parts[partIndex])
            ),
          },
        },
        lastContent: group.type === 'single' && (isHeaderThought || row.kind === 'plan')
          && !record.hasOlderSegments
          && !record.hasNewerSegments
          && !message.parts.some(
            (part) => part !== group.part && isMessageContent(part),
          ),
        hasLaterParts: hasLaterParts(scope.segmentIndex, scope.groupIndex),
      }
      : null
    const block: DeletionSelection = {
      highlight: {
        messageId,
        ...scope,
        ...(isHeaderThought && { surface: 'header' as const }),
      },
      deletion,
    }
    return isHeaderThought ? block : withWholeMessage(block, wholeMessage)
  }

  return messageSelection
}
