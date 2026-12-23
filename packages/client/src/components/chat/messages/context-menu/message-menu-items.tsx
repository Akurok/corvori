import { ContextMenu } from '@/components/ui/context-menu'
import { CopyIcon, PencilIcon, TrashIcon as Trash2Icon } from '@/components/ui/icons'
import { writeClipboardText } from '@/lib/clipboard'
import { toastError } from '@/lib/notifications'

import type { DeletionTarget } from './deletion-target'
import type { MenuState } from './message-menu-state'

function copy(text: string) {
  void writeClipboardText(text).catch((error) =>
    toastError(error, 'Failed to copy message')
  )
}

type PreviewCallback = (active: boolean, source?: unknown) => void

type EditMenuProps = {
  edit: MenuState['edit']
  onEditBlock: () => void
  onEditMessage: () => void
  onPreviewBlock?: PreviewCallback
  onPreviewMessage?: PreviewCallback
}

export function EditMenu({
  edit,
  onEditBlock,
  onEditMessage,
  onPreviewBlock,
  onPreviewMessage,
}: EditMenuProps) {
  const editBlock = edit.block
    ? (
      <ContextMenu.Item
        onPreviewChange={onPreviewBlock}
        onSelect={onEditBlock}
      >
        <PencilIcon />
        Edit Block
      </ContextMenu.Item>
    )
    : null
  const editMessage = edit.messageText
    ? (
      <ContextMenu.Item
        onPreviewChange={onPreviewMessage}
        onSelect={onEditMessage}
      >
        <PencilIcon />
        Edit Message
      </ContextMenu.Item>
    )
    : null

  if (!editBlock || !editMessage) return editBlock ?? editMessage

  return (
    <ContextMenu.Sub>
      <ContextMenu.SubTrigger>
        <PencilIcon />
        Edit
      </ContextMenu.SubTrigger>
      <ContextMenu.SubContent>
        {editBlock}
        {editMessage}
      </ContextMenu.SubContent>
    </ContextMenu.Sub>
  )
}

type CopyMenuProps = MenuState['copy'] & {
  hasSelection: boolean
  onPreviewBlock?: PreviewCallback
  onPreviewMessage?: PreviewCallback
}

export function CopyMenu({
  blockText,
  messageText,
  hasSelection,
  onPreviewBlock,
  onPreviewMessage,
}: CopyMenuProps) {
  const copyMessage = messageText
    ? (
      <ContextMenu.Item
        onPreviewChange={hasSelection ? undefined : onPreviewMessage}
        onSelect={() => copy(messageText)}
      >
        <CopyIcon />
        {hasSelection ? 'Copy Selection' : 'Copy Message'}
      </ContextMenu.Item>
    )
    : null
  const copyBlock = blockText !== undefined
    ? (
      <ContextMenu.Item
        onPreviewChange={onPreviewBlock}
        onSelect={() => copy(blockText)}
      >
        <CopyIcon />
        Copy Block
      </ContextMenu.Item>
    )
    : null

  if (!copyMessage || !copyBlock) return copyMessage ?? copyBlock

  return (
    <ContextMenu.Sub>
      <ContextMenu.SubTrigger>
        <CopyIcon />
        Copy
      </ContextMenu.SubTrigger>
      <ContextMenu.SubContent>
        {copyBlock}
        {copyMessage}
      </ContextMenu.SubContent>
    </ContextMenu.Sub>
  )
}

type DeleteMenuProps = {
  deletion: DeletionTarget
  wholeMessage?: DeletionTarget | null
  onDelete: (target: DeletionTarget) => void
  onPreviewSelection?: PreviewCallback
  onPreviewMessage?: PreviewCallback
}

export function DeleteMenu({
  deletion,
  wholeMessage,
  onDelete,
  onPreviewSelection,
  onPreviewMessage,
}: DeleteMenuProps) {
  const deleteSelection = (
    <ContextMenu.Item
      variant='destructive'
      onPreviewChange={!wholeMessage && deletion.kind === 'message'
        ? (onPreviewMessage ?? onPreviewSelection)
        : onPreviewSelection}
      onSelect={() => onDelete(deletion)}
    >
      <Trash2Icon />
      {deletion.label}
    </ContextMenu.Item>
  )
  if (!wholeMessage) return deleteSelection

  return (
    <ContextMenu.Sub>
      <ContextMenu.SubTrigger>
        <Trash2Icon />
        Delete
      </ContextMenu.SubTrigger>
      <ContextMenu.SubContent>
        {deleteSelection}
        <ContextMenu.Item
          variant='destructive'
          onPreviewChange={onPreviewMessage}
          onSelect={() => onDelete(wholeMessage)}
        >
          <Trash2Icon />
          {wholeMessage.label}
        </ContextMenu.Item>
      </ContextMenu.SubContent>
    </ContextMenu.Sub>
  )
}
