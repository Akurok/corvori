import type { MessageRecord } from '@/lib/chat'
import { extractTextFromMessage, isEditableMessage } from '@/lib/chat'
import { isRenderablePartGroup, type PartAddress } from '@/lib/chat/parts'
import type { SegmentGroups } from '@/lib/chat/rows'
import { isFileUIPart, isReasoningUIPart, isTextUIPart, isToolUIPart } from '@/lib/chat/ui-parts'
import type { UIMessage } from 'ai'

import type { HighlightTarget } from '../message-highlight-context'

/** Which group the menu acts on, or null for message-wide. */
export type GroupScope = { segmentIndex: number; groupIndex: number }

type TextBlock = {
  text: string
  address: PartAddress
}

const multipleRenderableGroups = new WeakMap<SegmentGroups[], boolean>()

export type MenuState = {
  multiGroup: boolean
  edit: {
    block?: TextBlock
    messageText?: string
  }
  copy: {
    blockText?: string
    messageText?: string
  }
  retry: boolean
}

/** Resolves the rendered text block target(s) copied or edited by message actions. */
export function textBlockHighlight(
  messageId: string,
  slices: SegmentGroups[],
): HighlightTarget | { targets: HighlightTarget[] } | null {
  const targets: HighlightTarget[] = []
  for (const slice of slices) {
    for (const [groupIndex, group] of slice.groups.entries()) {
      if (group.type !== 'single' || !isTextUIPart(group.part)) continue
      if (!group.part.text.trim()) continue
      targets.push({
        messageId,
        segmentIndex: slice.segmentIndex,
        groupIndex,
      })
    }
  }
  if (!targets.length) return null
  return targets.length === 1 ? targets[0]! : { targets }
}

/** Resolves the selected group and whether the menu can target a block. */
export function resolveMessageMenuScope(
  parts: UIMessage['parts'],
  slices: SegmentGroups[],
  scope: GroupScope | null,
) {
  const slice = scope
    ? slices.find((candidate) => candidate.segmentIndex === scope.segmentIndex)
    : undefined
  const group = scope && slice ? slice.groups[scope.groupIndex] : undefined
  const blockPart = group?.type === 'single' ? group.part : undefined
  const isReasoningBlock = Boolean(blockPart && isReasoningUIPart(blockPart))
  const hasBlockLevelStructure = hasBlockLevelParts(parts)
  const multiGroup = hasMultipleRenderableGroups(slices)
  const hasDistinctBlock = multiGroup
    && group !== undefined
    && (hasBlockLevelStructure || isReasoningBlock)

  return {
    slice,
    group,
    blockPart,
    multiGroup,
    hasBlockLevelStructure,
    hasDistinctBlock,
  }
}

function hasMultipleRenderableGroups(slices: SegmentGroups[]) {
  const cached = multipleRenderableGroups.get(slices)
  if (cached !== undefined) return cached

  let count = 0
  for (const slice of slices) {
    for (const group of slice.groups) {
      if (!isRenderablePartGroup(group) || ++count < 2) continue
      multipleRenderableGroups.set(slices, true)
      return true
    }
  }
  multipleRenderableGroups.set(slices, false)
  return false
}

export function getMessageContextMenuState(
  message: UIMessage,
  slices: SegmentGroups[],
  record: MessageRecord | undefined,
  scope: GroupScope | null,
  canMutate: boolean,
): MenuState {
  const messageText = record?.type === 'contextReset'
    ? '/new'
    : extractTextFromMessage(message) || undefined

  const { group, blockPart, multiGroup, hasBlockLevelStructure } =
    resolveMessageMenuScope(message.parts, slices, scope)

  const blockText = getCopyableBlockText(blockPart)
  // Skip "Copy Block" when it would copy exactly the same text as "Copy Message"
  const canCopyBlock = multiGroup && blockText !== undefined && blockText !== messageText

  const editBlock = multiGroup
      && hasBlockLevelStructure
      && scope
      && group?.type === 'single'
      && blockPart
      && isTextUIPart(blockPart)
    ? {
      text: blockPart.text,
      address: { segmentIndex: scope.segmentIndex, partIndex: group.index },
    }
    : undefined

  const availableEditBlock = canMutate ? editBlock : undefined
  const editMessageText = messageText && isEditableMessage(message)
    ? messageText
    : undefined // prettier-ignore
  const availableEditMessageText = canMutate ? editMessageText : undefined

  return {
    multiGroup,
    edit: {
      block: availableEditBlock,
      messageText: availableEditMessageText,
    },
    copy: {
      blockText: canCopyBlock ? blockText : undefined,
      messageText,
    },
    retry: canMutate && message.role === 'assistant',
  }
}

function hasBlockLevelParts(parts: UIMessage['parts']): boolean {
  return parts.some(isStructuralPart) || parts.filter(isTextUIPart).length > 1
}

function isStructuralPart(part: UIMessage['parts'][number]): boolean {
  return isFileUIPart(part) || isToolUIPart(part)
}

function getCopyableBlockText(
  part: UIMessage['parts'][number] | undefined,
): string | undefined {
  return part && (isTextUIPart(part) || isReasoningUIPart(part))
    ? part.text
    : undefined
}
