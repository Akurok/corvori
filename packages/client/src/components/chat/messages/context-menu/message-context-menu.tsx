import type { ContextMenuOpenTarget } from '@/components/ui'
import { ContextMenu } from '@/components/ui'
import { ReplyIcon, RotateCcwIcon } from '@/components/ui/icons'
import { useMessageStore, useRetryMessage } from '@/hooks/chat'
import type { MessageRecord } from '@/lib/chat'
import { avatarGroupSelection } from '@/lib/chat/message-backgrounds'
import { type MessageRow, segmentGroupsFor } from '@/lib/chat/rows'
import type { ReplySelection } from '@cv/convex/validators/messages'
import type { UIMessage } from 'ai'
import { useCallback, useMemo, useRef, useState } from 'react'

import { prefetchRichTextEditor } from '../editor/editable-text'
import { useMessageEdit } from '../editor/message-edit-context'
import { captureMessageEditSelection, messageEditSelectionOptions, type MessageEditSelectionSnapshot } from '../message-edit-selection'
import { useMessageHighlight } from '../message-highlight-context'
import { captureQuoteSelection } from '../message-quote-selection'
import { useReplyAction } from '../reply-action'
import { useConfirmDeletion } from './delete-confirmations'
import { resolveDeletionTarget } from './deletion-target'
import { MESSAGE_MENU_TRIGGER_CLASS } from './forward-message-menu'
import { CopyMenu, DeleteMenu, EditMenu } from './message-menu-items'
import { getMessageContextMenuState, type GroupScope, resolveHeaderScope } from './message-menu-state'
import { type MessageTarget, resolveMessageTarget, TargetActions } from './target-actions'
import { resolveWorkDeletion } from './work-deletion'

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
  selectedText?: string
  quote?: ReplySelection
}

function getSelectedText(): string | undefined {
  return document.getSelection()?.toString() || undefined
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
  const editingMessageId = editCtx?.editingMessageId
  const isEditingThisMessage = editingMessageId === message.id

  const editSelectionRef = useRef<MessageEditSelectionSnapshot | null>(null)
  const pointerQuoteRef = useRef<(ContextMenuOpenTarget & {
    quote?: ReplySelection
  }) | null>(null)
  const ownsHighlightRef = useRef(false)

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
  const hasEditOrCopy = hasEdit || hasCopy
  const deletion = canMutate && selection?.context.deletion
  const wholeMessage = selection?.context.wholeMessage?.deletion
  const hasMessageActions = reply || menu.retry || hasEditOrCopy || deletion
  const messageTarget = selection?.target
  const hasTargetActions = messageTarget?.download || messageTarget?.link

  function quoteFromSelection() {
    if (record) return captureQuoteSelection(message.id, record.selectedVersion)
  }

  function preserveSelection(event: React.MouseEvent) {
    pointerQuoteRef.current = null
    if (event.button !== 2 || event.shiftKey) return
    const point = {
      x: event.clientX,
      y: event.clientY,
      target: event.target instanceof Element && event.target !== event.currentTarget
        ? event.target
        : null,
    }
    // WebKit can select the word under the pointer before dispatching contextmenu.
    pointerQuoteRef.current = { ...point, quote: quoteFromSelection() }
    if (getSelectedText()) event.preventDefault()
  }

  function handleOpen(point: ContextMenuOpenTarget) {
    const { x, y, target } = point
    const press = pointerQuoteRef.current
    pointerQuoteRef.current = null
    const fromPress = press && press.target === target && press.x === x && press.y === y
    const quote = fromPress ? press.quote : quoteFromSelection()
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
    setSelection({
      scope: next,
      target: nextTarget,
      context,
      selectedText: getSelectedText(),
      quote,
    })
    if (ownsHighlightRef.current) setHighlightTarget?.(context.highlight)
  }

  function handleOpenChange(open: boolean) {
    if (!setHighlightTarget) return
    if (open) {
      ownsHighlightRef.current = true
      setHighlightTarget(selection?.context.highlight ?? null)
      return
    }

    if (ownsHighlightRef.current) {
      ownsHighlightRef.current = false
      setHighlightTarget(null)
    }
  }

  const previewWholeMessage = useCallback(
    (active: boolean) => {
      const context = selection?.context
      const target = context?.wholeMessage?.highlight
      if (!ownsHighlightRef.current || !context || !target) return

      setHighlightTarget?.((current) => {
        if (active) return target
        return current === target ? context.highlight : current
      })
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

  if (isEditingThisMessage) return children

  return (
    <ContextMenu onOpen={handleOpen} onOpenChange={handleOpenChange}>
      <ContextMenu.Trigger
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
    </ContextMenu>
  )
}
