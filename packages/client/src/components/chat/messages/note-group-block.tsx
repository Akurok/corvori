import { Accordion, Button, ContextMenu } from '@/components/ui'
import { useActiveSession, useMessageStore, useUserProfile } from '@/hooks/chat'
import { useNoteExpansion } from '@/hooks/chat/note-expansion'
import { canMutateMessage } from '@/lib/chat'
import type { MessageRow } from '@/lib/chat/rows'
import { NotepadTextIcon, Trash2Icon } from 'lucide-react'
import { useMemo, useState, useSyncExternalStore } from 'react'

import { useConfirmDeletion } from './context-menu/delete-confirmations'
import { useMessageHighlightMenu } from './message-highlight-context'
import { useMessageList } from './message-list/message-list-context'
import { getMountedTransitionRows } from './virtualized-row-transition'

export function NoteGroupBlock({
  row,
}: {
  row: Extract<MessageRow, { kind: 'note-group' }>
}) {
  const [open, onOpenChange] = useNoteExpansion(row.key)
  const list = useMessageList()
  const count = row.messageIds.length

  return (
    <NoteGroupMenu messageIds={row.messageIds}>
      <Button
        data-slot='note-group-block'
        data-open={open}
        variant='plain'
        size={null}
        aria-expanded={open}
        aria-label={`${open ? 'Collapse' : 'Expand'} ${count} notes`}
        onClick={() => {
          list?.onLayoutChange()
          const mountedRows = getMountedTransitionRows(
            'data-note-group-id',
            row.key,
          )
          onOpenChange(!open, mountedRows)
        }}
        className='chat-header-focus chat-summary-row text-muted-foreground flex max-w-full items-center justify-start gap-2 text-left text-xs whitespace-normal focus-visible:ring-0'
      >
        <NotepadTextIcon className='size-3.5' />
        <span className='min-w-0 wrap-anywhere'>{count} notes</span>
        <Accordion.Icon
          aria-hidden
          isExpanded={open}
          className='chat-collapsible-chevron shrink-0'
        />
      </Button>
    </NoteGroupMenu>
  )
}

function NoteGroupMenu({
  messageIds,
  children,
}: {
  messageIds: string[]
  children: React.ReactNode
}) {
  const confirm = useConfirmDeletion()
  const [selection, setSelection] = useState(messageIds)
  const canDelete = useCanDeleteNoteGroup(messageIds)
  const highlight = useMemo(
    () => ({ messageIds: new Set(selection) }),
    [selection],
  )
  const handleHighlightOpenChange = useMessageHighlightMenu(highlight)

  return (
    <ContextMenu
      disabled={!canDelete}
      onOpen={() => setSelection(messageIds)}
      onOpenChange={handleHighlightOpenChange}
    >
      <ContextMenu.Trigger>{children}</ContextMenu.Trigger>
      <ContextMenu.Content>
        <ContextMenu.Item
          variant='destructive'
          disabled={!canDelete}
          onSelect={() =>
            confirm({
              kind: 'group',
              messageId: selection[0]!,
              messageIds: selection,
              noteCount: selection.length,
              label: 'Delete group',
              noun: 'group',
            })}
        >
          <Trash2Icon />
          Delete group
        </ContextMenu.Item>
      </ContextMenu.Content>
    </ContextMenu>
  )
}

function useCanDeleteNoteGroup(messageIds: string[]) {
  const store = useMessageStore()
  const session = useActiveSession()
  const profile = useUserProfile()

  return useSyncExternalStore(store.subscribe, () =>
    messageIds.every((id) => {
      const message = store.getMessage(id)
      const record = store.getMessageMetadata(id)
      return (
        message !== null && canMutateMessage(message, record, session, profile)
      )
    }))
}
