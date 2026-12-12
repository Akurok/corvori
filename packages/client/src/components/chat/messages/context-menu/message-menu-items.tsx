import { ContextMenu } from '@/components/ui'
import { writeClipboardText } from '@/lib/clipboard'
import { toastError } from '@/lib/notifications'
import { CopyIcon, PencilIcon, TrashIcon as Trash2Icon } from '@/components/ui/icons'
import { useCallback } from 'react'

import type { DeletionTarget } from './deletion-target'
import type { MenuState } from './message-menu-state'

function copy(text: string) {
  void writeClipboardText(text).catch((error) =>
    toastError(error, 'Failed to copy message'),
  )
}

type EditMenuProps = {
  edit: MenuState['edit']
  onEditBlock: () => void
  onEditMessage: () => void
}

export function EditMenu({ edit, onEditBlock, onEditMessage }: EditMenuProps) {
  if (edit.submenu) {
    return (
      <ContextMenu.Sub>
        <ContextMenu.SubTrigger>
          <PencilIcon />
          Edit
        </ContextMenu.SubTrigger>
        <ContextMenu.SubContent>
          {edit.block && (
            <ContextMenu.Item onSelect={onEditBlock}>
              <PencilIcon />
              Edit Block
            </ContextMenu.Item>
          )}
          {edit.messageText && (
            <ContextMenu.Item onSelect={onEditMessage}>
              <PencilIcon />
              Edit Message
            </ContextMenu.Item>
          )}
        </ContextMenu.SubContent>
      </ContextMenu.Sub>
    )
  }

  if (!edit.messageText) return null

  return (
    <ContextMenu.Item onSelect={onEditMessage}>
      <PencilIcon />
      Edit Message
    </ContextMenu.Item>
  )
}

type CopyMenuProps = MenuState['copy'] & {
  hasSelection: boolean
}

export function CopyMenu({
  blockText,
  messageText,
  hasSelection,
}: CopyMenuProps) {
  const copyMessage = messageText ? (
    <ContextMenu.Item onSelect={() => copy(messageText)}>
      <CopyIcon />
      {hasSelection ? 'Copy Selection' : 'Copy Message'}
    </ContextMenu.Item>
  ) : null
  const copyBlock =
    blockText !== undefined ? (
      <ContextMenu.Item onSelect={() => copy(blockText)}>
        <CopyIcon />
        Copy Block
      </ContextMenu.Item>
    ) : null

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
  onPreviewMessage?: (active: boolean) => void
}

export function DeleteMenu({
  deletion,
  wholeMessage,
  onDelete,
  onPreviewMessage,
}: DeleteMenuProps) {
  const clearPreview = useCallback(
    () => onPreviewMessage?.(false),
    [onPreviewMessage],
  )
  const deleteSelection = (
    <ContextMenu.Item variant="destructive" onSelect={() => onDelete(deletion)}>
      <Trash2Icon />
      {deletion.label}
    </ContextMenu.Item>
  )
  if (!wholeMessage) return deleteSelection

  return (
    <ContextMenu.Sub onClose={clearPreview}>
      <ContextMenu.SubTrigger>
        <Trash2Icon />
        Delete
      </ContextMenu.SubTrigger>
      <ContextMenu.SubContent>
        {deleteSelection}
        <ContextMenu.Item
          variant="destructive"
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
