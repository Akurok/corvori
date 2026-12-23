import type { ContextMenuOpenTarget } from '@/components/ui/context-menu'
import { ContextMenu } from '@/components/ui/context-menu'
import type { MessageRecord } from '@/lib/chat'
import { type MessageRow, segmentGroupsFor } from '@/lib/chat/rows'
import type { ReasoningPart } from '@cv/convex/model/chat/types'
import type { UIMessage } from 'ai'
import { type ReactElement, type RefObject, useCallback, useMemo, useRef, useState } from 'react'

import type { HighlightSelection } from '../message-highlight-context'
import { useConfirmDeletion } from './delete-confirmations'
import { resolveDeletionTarget } from './deletion-target'
import type { PointerSelection } from './message-context-menu'
import { CopyMenu, DeleteMenu } from './message-menu-items'
import { useMenuHighlight } from './use-menu-highlight'

const THOUGHT_TARGET_SELECTOR =
  '[data-slot="reasoning-highlight"], [data-slot="reasoning-content"]'

type HeaderThoughtMenuProps = {
  message: UIMessage
  record?: MessageRecord
  row: MessageRow
  part: ReasoningPart
  segmentIndex: number
  groupIndex: number
  canMutate: boolean
  /** Overrides copied text when the trigger represents multiple thoughts. */
  copyText?: () => string
  surface?: 'header' | 'thought'
  /** Disables block deletion on aggregate multi-thought triggers. */
  allowDelete?: boolean
  contentRef?: RefObject<HTMLDivElement | null>
  children: ReactElement
}

type ThoughtSelection = {
  highlight: HighlightSelection
  selectedText?: string
}

function isThoughtTarget(target: Element | null) {
  return Boolean(target?.closest(THOUGHT_TARGET_SELECTOR))
}

function captureContainerTextRange(
  container: HTMLElement | null | undefined,
  target: Element | null,
): Range | undefined {
  if (!container || !target || !container.contains(target)) return
  const selection = document.getSelection()
  if (!selection || selection.isCollapsed || selection.rangeCount !== 1) return
  const range = selection.getRangeAt(0)
  if (!range.toString().trim()) return
  if (
    container.contains(range.startContainer)
    && container.contains(range.endContainer)
  ) {
    return range.cloneRange()
  }
}

/** Thought-only context menu for header reasoning toggle and expanded content. */
export function HeaderThoughtMenu({
  message,
  record,
  row,
  part,
  segmentIndex,
  groupIndex,
  canMutate,
  copyText: copyTextOverride,
  allowDelete = true,
  surface = 'header',
  contentRef,
  children,
}: HeaderThoughtMenuProps) {
  const setConfirm = useConfirmDeletion()
  const pointerSelection = useRef<PointerSelection | null>(null)
  const [selection, setSelection] = useState<ThoughtSelection | null>(null)

  const scope = useMemo(
    () => ({ segmentIndex, groupIndex }),
    [segmentIndex, groupIndex],
  )
  const blockHighlight = useMemo(
    () => ({
      messageId: message.id,
      segmentIndex,
      groupIndex,
      surface,
    }),
    [message.id, segmentIndex, groupIndex, surface],
  )
  const { deletion } = useMemo(
    () =>
      resolveDeletionTarget({
        message,
        record,
        row,
        slices: segmentGroupsFor(message, record),
        scope,
      }),
    [message, record, row, scope],
  )

  const baseHighlight = selection?.highlight ?? blockHighlight
  const { onOpenChange, preview, sync } = useMenuHighlight(baseHighlight)
  const hasRangeSelection = Boolean(selection && 'range' in selection.highlight)

  const previewBlock = useCallback(
    (active: boolean, source?: unknown) => preview(blockHighlight, active, source),
    [preview, blockHighlight],
  )

  function preserveSelection(event: React.MouseEvent) {
    pointerSelection.current = null
    if (event.button !== 2 || event.shiftKey) return
    const target = event.target instanceof Element && event.target !== event.currentTarget
      ? event.target
      : null
    if (!isThoughtTarget(target)) return
    const range = captureContainerTextRange(contentRef?.current, target)
    pointerSelection.current = {
      x: event.clientX,
      y: event.clientY,
      target,
      range,
    }
    if (range) event.preventDefault()
  }

  function handleOpen({ x, y, target }: ContextMenuOpenTarget) {
    const press = pointerSelection.current
    pointerSelection.current = null
    if (!isThoughtTarget(target)) {
      setSelection(null)
      return
    }
    const samePress = press
      && press.x === x
      && press.y === y
      && press.target === target
    const range = samePress
      ? press.range
      : captureContainerTextRange(contentRef?.current, target)
    const highlight: HighlightSelection = range ? { range } : blockHighlight
    setSelection({
      highlight,
      selectedText: range?.toString() || undefined,
    })
    sync(highlight)
  }

  const selectedText = selection?.selectedText
  const copyText = selection ? (copyTextOverride?.() ?? part.text) : undefined

  return (
    <ContextMenu onOpen={handleOpen} onOpenChange={onOpenChange}>
      <ContextMenu.Trigger onMouseDown={preserveSelection}>
        {children}
      </ContextMenu.Trigger>
      <ContextMenu.Content>
        {selection && (
          <>
            <CopyMenu
              blockText={selectedText === undefined ? copyText || undefined : undefined}
              messageText={selectedText}
              hasSelection={selectedText !== undefined}
            />
            {allowDelete && canMutate && deletion && (
              <DeleteMenu
                deletion={deletion}
                onDelete={setConfirm}
                onPreviewSelection={hasRangeSelection ? previewBlock : undefined}
              />
            )}
          </>
        )}
      </ContextMenu.Content>
    </ContextMenu>
  )
}
