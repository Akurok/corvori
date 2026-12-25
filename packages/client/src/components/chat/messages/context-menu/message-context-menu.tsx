import type { ContextMenuOpenTarget } from '@/components/ui'
import { ContextMenu } from '@/components/ui'
import { ArrowReloadHorizontalIcon, ReplyIcon, SparklesIcon } from '@/components/ui/icons'
import { readTerminalSelection } from '@/components/ui/terminal'
import { useMessageStore, useRetryMessage } from '@/hooks/chat'
import type { MessageRecord } from '@/lib/chat'
import { type MessageRow, segmentGroupsFor } from '@/lib/chat/rows'
import type { ReplySelection } from '@cv/convex/validators/messages'
import type { UIMessage } from 'ai'
import { lazy, Suspense, useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'

import { writingTarget } from '@/lib/tiptap/writing-target'
import type { Editor } from '@tiptap/core'
import { prefetchRichTextEditor } from '../editor/editable-text'
import { useMessageEdit } from '../editor/message-edit-context'
import { captureMessageEditSelection, captureMessageTextRange, messageEditSelectionOptions, type MessageEditSelectionSnapshot } from '../message-edit-selection'
import type { HighlightSelection } from '../message-highlight-context'
import { captureQuoteSelection } from '../message-quote-selection'
import { useReplyAction } from '../reply-action'
import { DraftReword, MessageRewordBubble } from '../reword/bubble'
import { captureRewordSelection, type RewordSelection } from '../reword/selection'
import { useConfirmDeletion } from './delete-confirmations'
import { createWholeMessageSelection, resolveDeletionTarget, withWholeMessage } from './deletion-target'
import { MESSAGE_MENU_TRIGGER_CLASS } from './forward-message-menu'
import { CopyMenu, DeleteMenu, EditMenu } from './message-menu-items'
import { getMessageContextMenuState, type GroupScope, textBlockHighlight } from './message-menu-state'
import { type MessageTarget, resolveMessageTarget, TargetActions } from './target-actions'
import { useMenuHighlight } from './use-menu-highlight'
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

export type PointerSelection = ContextMenuOpenTarget & {
  range?: Range
  hadSelection?: boolean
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
  const setConfirm = useConfirmDeletion()
  const [selection, setSelection] = useState<MenuSelection | null>(null)
  const rewordScope = useId()
  const [reword, setReword] = useState<RewordSelection>()
  const pointerSelection = useRef<PointerSelection | null>(null)
  const editingMessageId = editCtx?.editingMessageId
  const isEditingThisMessage = editingMessageId === message.id

  const editSelectionRef = useRef<MessageEditSelectionSnapshot | null>(null)
  const {
    onOpenChange: handleOpenChange,
    preview: previewHighlight,
    sync: syncMenuHighlight,
  } = useMenuHighlight(selection?.highlight ?? null)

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
  const textTargets = useMemo(
    () => (menu.multiGroup ? textBlockHighlight(message.id, slices) : null),
    [menu.multiGroup, message.id, slices],
  )
  const selectionHighlight = selection && 'range' in selection.highlight
    ? selection.context.highlight
    : null
  const messageTextPreview = textTargets ?? selectionHighlight
  const wholeMessageHighlight = useMemo(
    () =>
      selection?.context.wholeMessage?.highlight
        ?? { messageIds: new Set([message.id]) },
    [message.id, selection],
  )

  const messageTarget = selection?.target
  const hasTargetActions = messageTarget?.download || messageTarget?.link
  const targetPreview = useMemo<HighlightSelection | null>(() => {
    if (messageTarget?.anchor) return { link: messageTarget.anchor }
    if (messageTarget?.attachment) {
      return { attachment: messageTarget.attachment }
    }
    return null
  }, [messageTarget])

  const previewTarget = useCallback(
    (active: boolean, source?: unknown) =>
      previewHighlight(targetPreview, active, source),
    [previewHighlight, targetPreview],
  )
  const previewBlock = useCallback(
    (active: boolean, source?: unknown) =>
      previewHighlight(selectionHighlight, active, source),
    [previewHighlight, selectionHighlight],
  )
  const previewMessageText = useCallback(
    (active: boolean, source?: unknown) =>
      previewHighlight(messageTextPreview, active, source),
    [previewHighlight, messageTextPreview],
  )
  const previewWholeMessage = useCallback(
    (active: boolean, source?: unknown) =>
      previewHighlight(wholeMessageHighlight, active, source),
    [previewHighlight, wholeMessageHighlight],
  )

  const hasEdit = Boolean(menu.edit.block || menu.edit.messageText)
  const messageCopyText = selection?.selectedText ?? menu.copy.messageText
  const hasCopy = menu.copy.blockText !== undefined || Boolean(messageCopyText)
  const deletion = canMutate && selection?.context.deletion
  const wholeMessage = selection?.context.wholeMessage?.deletion
  const hasAiActions = Boolean(menu.retry || selection?.reword)
  const hasManualActions = Boolean(hasEdit || hasCopy || deletion)
  const hasMessageActions = Boolean(reply || hasAiActions || hasManualActions)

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
    // WebKit can change the selection before dispatching contextmenu.
    const hadSelection = !!getSelectedText()
    pointerSelection.current = {
      hadSelection,
      x: event.clientX,
      y: event.clientY,
      target,
      range: captureMessageTextRange(message.id),
    }
    if (hadSelection) event.preventDefault()
  }

  function handleOpen({ x, y, target }: ContextMenuOpenTarget) {
    const press = pointerSelection.current
    pointerSelection.current = null
    const samePress = press && press.x === x && press.y === y && press.target === target
    const terminalSelection = readTerminalSelection(target)
    let range: Range | undefined
    if (!terminalSelection) {
      // Clear only the word WebKit selected on right-click, preserving cross-message ranges.
      if (samePress && !press.hadSelection) document.getSelection()?.removeAllRanges()
      range = samePress ? press.range : captureMessageTextRange(message.id)
    }
    const nextTarget = resolveMessageTarget(target)
    // Preload the editor in case the user intends to edit the message
    if (canMutate) prefetchRichTextEditor()
    editSelectionRef.current = captureMessageEditSelection(message.id, x, y)

    const next = target ? groupScope : null

    const context = row.kind === 'work'
      ? withWholeMessage(
        resolveWorkDeletion(row, store),
        createWholeMessageSelection(message.id, record),
      )
      : resolveDeletionTarget({
        message,
        row,
        record,
        slices,
        scope: next,
        tile: nextTarget?.attachment,
      })
    const highlight = range ? { range } : context.highlight

    setSelection({
      scope: next,
      target: nextTarget,
      context,
      highlight,
      selectedText: terminalSelection || range?.toString() || getSelectedText(),
      quote: range && record
        ? captureQuoteSelection(message.id, record.selectedVersion, range)
        : undefined,
      reword: captureReword(range),
    })
    syncMenuHighlight(highlight)
  }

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
    if (!target) return
    // Collapse the editor's visible Markdown delimiters before tracking the range.
    editor.view.dom.blur()
    const { doc, selection: { from, to } } = editor.state
    const selection = doc.textBetween(from, to, '\n', '\n').trim()
    if (selection) setReword({ ...target, selection, draft: writingTarget(editor) })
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
            <TargetActions
              target={messageTarget}
              onPreviewTarget={targetPreview ? previewTarget : undefined}
            />
            {hasMessageActions && <ContextMenu.Separator />}
          </>
        )}
        {reply && (
          <>
            <ContextMenu.Item
              onSelect={reply}
              disabled={Boolean(editingMessageId)}
            >
              <ReplyIcon />
              {selection?.quote ? 'Quote' : 'Reply'}
            </ContextMenu.Item>
            {(hasAiActions || hasManualActions) && <ContextMenu.Separator />}
          </>
        )}
        {hasAiActions && (
          <>
            {menu.retry && (
              <ContextMenu.Item
                onPreviewChange={previewWholeMessage}
                onSelect={() => retryMessage(message.id)}
              >
                <ArrowReloadHorizontalIcon />
                Retry Message
              </ContextMenu.Item>
            )}
            {selection?.reword && (
              <ContextMenu.Item onSelect={() => setReword(selection.reword)}>
                <SparklesIcon />
                Reword Selection
              </ContextMenu.Item>
            )}
            {hasManualActions && <ContextMenu.Separator />}
          </>
        )}
        <EditMenu
          edit={menu.edit}
          onEditBlock={startEditBlock}
          onEditMessage={startEditMessage}
          onPreviewBlock={selectionHighlight ? previewBlock : undefined}
          onPreviewMessage={messageTextPreview ? previewMessageText : undefined}
        />
        <CopyMenu
          blockText={menu.copy.blockText}
          messageText={messageCopyText}
          hasSelection={selection?.selectedText !== undefined}
          onPreviewBlock={selectionHighlight ? previewBlock : undefined}
          onPreviewMessage={messageTextPreview ? previewMessageText : undefined}
        />
        {deletion && (
          <DeleteMenu
            deletion={deletion}
            wholeMessage={wholeMessage}
            onDelete={setConfirm}
            onPreviewSelection={selectionHighlight ? previewBlock : undefined}
            onPreviewMessage={previewWholeMessage}
          />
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
