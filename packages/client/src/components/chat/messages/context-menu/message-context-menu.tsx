import type { ContextMenuOpenTarget } from '@/components/ui'
import { ContextMenu } from '@/components/ui'
import { ReplyIcon, RotateCcwIcon, SparklesIcon } from '@/components/ui/icons'
import { useMessageStore, useRetryMessage } from '@/hooks/chat'
import type { MessageRecord } from '@/lib/chat'
import { avatarGroupSelection } from '@/lib/chat/message-backgrounds'
import { type MessageRow, segmentGroupsFor } from '@/lib/chat/rows'
import type { ReplySelection } from '@cv/convex/validators/messages'
import type { UIMessage } from 'ai'
import { lazy, Suspense, useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'

import { writingTarget } from '@/lib/tiptap/writing-target'
import type { Editor } from '@tiptap/core'
import { prefetchRichTextEditor } from '../editor/editable-text'
import { useMessageEdit } from '../editor/message-edit-context'
import { captureMessageEditSelection, captureMessageTextRange, messageEditSelectionOptions, type MessageEditSelectionSnapshot } from '../message-edit-selection'
import { type HighlightSelection, useMessageHighlight } from '../message-highlight-context'
import { captureQuoteSelection } from '../message-quote-selection'
import { useReplyAction } from '../reply-action'
import { DraftReword, MessageRewordBubble } from '../reword/bubble'
import { captureRewordSelection, type RewordSelection } from '../reword/selection'
import { useConfirmDeletion } from './delete-confirmations'
import { resolveDeletionTarget } from './deletion-target'
import { MESSAGE_MENU_TRIGGER_CLASS } from './forward-message-menu'
import { CopyMenu, DeleteMenu, EditMenu } from './message-menu-items'
import { getMessageContextMenuState, type GroupScope, resolveHeaderScope } from './message-menu-state'
import { type MessageTarget, resolveMessageTarget, TargetActions } from './target-actions'
import { resolveWorkDeletion } from './work-deletion'

const RewordPopover = lazy(() =>
  import('../reword/reword-popover').then(({ RewordPopover }) => ({
    default: RewordPopover,
  }))
)

export type MessageContextMenuProps = {
  message: UIMessage
  record?: MessageRecord
  row: MessageRow
  canMutate: boolean
  children: React.ReactElement
}

type MenuSelection = {
  scope: GroupScope | null
  target: MessageTarget | null
  context: ReturnType<typeof resolveDeletionTarget>
  highlight: HighlightSelection
  selectedText?: string
  quote?: ReplySelection
  reword?: RewordSelection
}

function getSelectedText(): string | undefined {
  return document.getSelection()?.toString() || undefined
}

/** Undo WebKit's automatic word or link selection before resolving menu actions. */
function restorePointerSelection(range?: Range) {
  const selection = document.getSelection()
  if (!selection || selection.toString() === (range?.toString() ?? '')) return
  selection.removeAllRanges()
  if (range?.commonAncestorContainer.isConnected) selection.addRange(range)
}

export function MessageContextMenu({
  message,
  record,
  row,
  canMutate,
  children,
}: MessageContextMenuProps) {
  const store = useMessageStore()
  const editCtx = useMessageEdit()
  const retryMessage = useRetryMessage()
  const setHighlightTarget = useMessageHighlight()?.setTarget
  const setConfirm = useConfirmDeletion()
  const [selection, setSelection] = useState<MenuSelection | null>(null)
  const rewordScope = useId()
  const [reword, setReword] = useState<RewordSelection>()
  const pointerSelection = useRef<(ContextMenuOpenTarget & { range?: Range }) | null>(
    null,
  )
  const editingMessageId = editCtx?.editingMessageId
  const isEditingThisMessage = editingMessageId === message.id

  const editSelectionRef = useRef<MessageEditSelectionSnapshot | null>(null)
  const menuHighlightRef = useRef<HighlightSelection | null>(null)

  const clearMenuHighlight = useCallback(() => {
    const previous = menuHighlightRef.current
    menuHighlightRef.current = null
    setHighlightTarget?.((current) => current === previous ? null : current)
  }, [setHighlightTarget])
  useEffect(() => clearMenuHighlight, [clearMenuHighlight])

  const slices = segmentGroupsFor(message, record)
  const groupScope = useMemo(
    () =>
      row.kind === 'group'
        ? { segmentIndex: row.segmentIndex, groupIndex: row.groupIndex }
        : null,
    [row],
  )
  const scope = selection ? selection.scope : groupScope
  const reply = useReplyAction(message, record, scope, selection?.quote)

  const menu = useMemo(
    () => getMessageContextMenuState(message, slices, record, scope, canMutate),
    [message, slices, record, scope, canMutate],
  )
  const hasEdit = menu.edit.submenu || Boolean(menu.edit.messageText)
  const messageCopyText = selection?.selectedText ?? menu.copy.messageText
  const hasCopy = menu.copy.blockText !== undefined || Boolean(messageCopyText)
  const hasEditOrCopy = hasEdit || hasCopy || Boolean(selection?.reword)
  const deletion = canMutate && selection?.context.deletion
  const wholeMessage = selection?.context.wholeMessage?.deletion
  const hasMessageActions = reply || menu.retry || hasEditOrCopy || deletion
  const messageTarget = selection?.target
  const hasTargetActions = messageTarget?.download || messageTarget?.link

  function captureReword(range: Range | undefined) {
    if (canMutate && !editingMessageId && !record?.hidden) {
      return captureRewordSelection({ messageId: message.id, record, slices, range })
    }
  }

  function preserveSelection(event: React.MouseEvent) {
    pointerSelection.current = null
    if (event.button !== 2 || event.shiftKey) return
    const target = event.target instanceof Element && event.target !== event.currentTarget
      ? event.target
      : null
    const selection = document.getSelection()
    const range = selection?.rangeCount && !selection.isCollapsed
      ? selection.getRangeAt(0).cloneRange()
      : undefined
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
    const samePress = press && press.x === x && press.y === y && press.target === target
    if (samePress) restorePointerSelection(press.range)
    const range = captureMessageTextRange(message.id)
    const nextTarget = resolveMessageTarget(target)
    // Preload the editor in case the user intends to edit the message
    if (canMutate) prefetchRichTextEditor()
    editSelectionRef.current = captureMessageEditSelection(message.id, x, y)

    const next = target ? (groupScope ?? resolveHeaderScope(row, target)) : null
    const avatar = row.kind === 'header'
      && target?.closest('[data-slot="avatar"]')
    const senderGroup = avatar
      ? avatarGroupSelection(store.getRows(), store.getIds(), row.messageId)
      : undefined
    const context = row.kind === 'work'
      ? resolveWorkDeletion(row, store)
      : resolveDeletionTarget({
        message,
        row,
        record,
        slices,
        scope: next,
        headerThinking: row.kind === 'header' && !avatar,
        tile: nextTarget?.attachment,
        senderGroup,
      })
    const highlight = range ? { range } : context.highlight
    setSelection({
      scope: next,
      target: nextTarget,
      context,
      highlight,
      selectedText: range?.toString() || getSelectedText(),
      quote: range && record
        ? captureQuoteSelection(message.id, record.selectedVersion, range)
        : undefined,
      reword: captureReword(range),
    })
    if (menuHighlightRef.current) {
      menuHighlightRef.current = highlight
      setHighlightTarget?.(highlight)
    }
  }

  function handleOpenChange(open: boolean) {
    if (!open) return clearMenuHighlight()
    const highlight = selection?.highlight ?? null
    menuHighlightRef.current = highlight
    setHighlightTarget?.(highlight)
  }

  const previewWholeMessage = useCallback(
    (active: boolean) => {
      const target = selection?.context.wholeMessage?.highlight
      if (!menuHighlightRef.current || !selection || !target) return
      if (active) {
        menuHighlightRef.current = target
        setHighlightTarget?.(target)
      } else if (menuHighlightRef.current === target) {
        const { highlight } = selection
        menuHighlightRef.current = highlight
        setHighlightTarget?.((current) => current === target ? highlight : current)
      }
    },
    [selection, setHighlightTarget],
  )

  function startEditBlock() {
    const block = menu.edit.block
    if (!block) return
    editCtx?.startEditing(message.id, block.text, {
      address: block.address,
      ...messageEditSelectionOptions(editSelectionRef.current, 'block'),
    })
  }

  function startEditMessage() {
    const { messageText } = menu.edit
    if (!messageText) return
    editCtx?.startEditing(message.id, messageText, {
      ...messageEditSelectionOptions(editSelectionRef.current, 'message'),
    })
  }

  const eligible = canMutate && !record?.hidden && !reword
  const popover = reword && (
    <Suspense fallback={null}>
      <RewordPopover target={reword} onClose={() => setReword(undefined)} />
    </Suspense>
  )

  function rewriteDraft(editor: Editor) {
    const range = document.getSelection()
    if (!range?.rangeCount) return
    const target = captureRewordSelection({
      messageId: message.id,
      record,
      slices,
      range: range.getRangeAt(0).cloneRange(),
    })
    if (target) setReword({ ...target, draft: writingTarget(editor) })
  }

  useEffect(() => () => reword?.draft?.release(), [reword])

  if (isEditingThisMessage) {
    return (
      <DraftReword value={eligible ? rewriteDraft : undefined}>
        {children}
        {popover}
      </DraftReword>
    )
  }

  return (
    <ContextMenu onOpen={handleOpen} onOpenChange={handleOpenChange}>
      <ContextMenu.Trigger
        id={rewordScope}
        className={row.kind === 'context-reset'
          ? undefined
          : MESSAGE_MENU_TRIGGER_CLASS}
        onMouseDown={preserveSelection}
      >
        {children}
      </ContextMenu.Trigger>
      <ContextMenu.Content>
        {hasTargetActions && messageTarget && (
          <>
            <TargetActions target={messageTarget} />
            {hasMessageActions && <ContextMenu.Separator />}
          </>
        )}
        {reply && (
          <ContextMenu.Item
            onSelect={reply}
            disabled={Boolean(editingMessageId)}
          >
            <ReplyIcon />
            {selection?.quote ? 'Quote' : 'Reply'}
          </ContextMenu.Item>
        )}
        {menu.retry && (
          <>
            <ContextMenu.Item onSelect={() => retryMessage(message.id)}>
              <RotateCcwIcon />
              Retry
            </ContextMenu.Item>
            {hasEditOrCopy && <ContextMenu.Separator />}
          </>
        )}
        <EditMenu
          edit={menu.edit}
          onEditBlock={startEditBlock}
          onEditMessage={startEditMessage}
        />
        {selection?.reword && (
          <ContextMenu.Item onSelect={() => setReword(selection.reword)}>
            <SparklesIcon />
            Reword
          </ContextMenu.Item>
        )}
        <CopyMenu
          blockText={menu.copy.blockText}
          messageText={messageCopyText}
          hasSelection={selection?.selectedText !== undefined}
        />
        {deletion && (
          <>
            {(menu.retry || hasEditOrCopy) && <ContextMenu.Separator />}
            <DeleteMenu
              deletion={deletion}
              wholeMessage={wholeMessage}
              onDelete={setConfirm}
              onPreviewMessage={previewWholeMessage}
            />
          </>
        )}
      </ContextMenu.Content>
      {eligible && !editingMessageId && row.kind === 'group' && (
        <MessageRewordBubble
          scope={rewordScope}
          capture={captureReword}
          open={setReword}
        />
      )}
      {popover}
    </ContextMenu>
  )
}
