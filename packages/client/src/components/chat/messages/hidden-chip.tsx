import { ContextMenu } from '@/components/ui'
import type { IconComponent } from '@/components/ui/icons'
import { AlarmClockIcon, BookOpenIcon, CircleXIcon, ClipboardListIcon, CopyIcon, EyeOffIcon, FolderSyncIcon, HourglassIcon, ListTodoIcon, LockKeyholeIcon, MessagesSquareIcon, ShrinkIcon, TerminalIcon, TrashIcon as Trash2Icon, TriangleAlertIcon } from '@/components/ui/icons'
import { useActiveSession, useUserProfile } from '@/hooks/chat'
import { useNoteExpansion } from '@/hooks/chat/note-expansion'
import type { MessageRecord } from '@/lib/chat'
import { canMutateMessage, extractTextFromMessage, messageExtra } from '@/lib/chat'
import { noteContentKey } from '@/lib/chat/note-state'
import type { HiddenChipPlacement } from '@/lib/chat/rows'
import { writeClipboardText } from '@/lib/clipboard'
import { toastError } from '@/lib/notifications'
import { cn, isTouchDevice } from '@/lib/utils'
import type { MessageExtra } from '@cv/convex/model/chat/types'
import type { UIMessage } from 'ai'

import { CollapsibleBlock } from './collapsible-block'
import { useConfirmDeletion } from './context-menu/delete-confirmations'
import { HiddenNoteContent } from './hidden-note-content'
import { useMessageHighlightMenu, useMessageHighlightRef } from './message-highlight-context'

export type ChipPresentation = {
  icon: IconComponent
  label: string
  /** What the delete confirmation calls the message. */
  noun: string
  /** Copied instead of the message parts, for chips that carry none. */
  copyText?: string
}

/** Returns the icon, label, and action metadata for a hidden note message. */
export function chipPresentation(
  record: MessageRecord | undefined,
): ChipPresentation {
  switch (record?.type) {
    case 'reminder': {
      const name = messageExtra(record, 'reminder')?.name
      return {
        icon: AlarmClockIcon,
        label: name ? `Reminder • ${name}` : 'Reminder',
        noun: 'reminder',
      }
    }
    case 'todo':
      return {
        icon: ListTodoIcon,
        label: 'Todo reminder',
        noun: 'reminder',
      }
    case 'skills':
      return { icon: BookOpenIcon, label: 'Skills updated', noun: 'note' }
    case 'capabilities':
      return { icon: ClipboardListIcon, label: 'Tools updated', noun: 'note' }
    case 'mcp':
      return {
        icon: ClipboardListIcon,
        label: 'MCP tools updated',
        noun: 'note',
      }
    case 'workspace': {
      const label = messageExtra(record, 'workspace')?.label
      return {
        icon: FolderSyncIcon,
        label: label ? `Workspace • ${label}` : 'Workspace unbound',
        noun: 'note',
      }
    }
    case 'sandbox':
      return {
        icon: LockKeyholeIcon,
        label: 'Sandbox policy',
        noun: 'note',
      }
    case 'mode': {
      const planning = messageExtra(record, 'mode')?.to === 'plan'
      return {
        icon: planning ? ClipboardListIcon : MessagesSquareIcon,
        label: planning ? 'Plan mode' : 'Normal mode',
        noun: 'note',
      }
    }
    case 'command':
      return commandPresentation(messageExtra(record, 'command'))
    default:
      return { icon: EyeOffIcon, label: 'Hidden message', noun: 'message' }
  }
}

/** A command chip reads as its invocation, prefixed by what became of it. */
function commandPresentation(
  command: MessageExtra['command'] | undefined,
): ChipPresentation {
  if (command?.source === 'contextWindow') {
    const label = 'Automatic compaction'
    return { icon: ShrinkIcon, label, noun: 'note', copyText: label }
  }

  const invocation = command
    ? `/${command.name}${command.argument ? ` ${command.argument}` : ''}`
    : 'Command'
  const base = { noun: 'command', copyText: invocation }

  switch (command?.status) {
    case 'queued':
      return { ...base, icon: HourglassIcon, label: `Queued • ${invocation}` }
    case 'failed':
      return {
        ...base,
        icon: TriangleAlertIcon,
        label: command.error
          ? `${invocation} — ${command.error}`
          : `Failed • ${invocation}`,
      }
    case 'cancelled':
      return {
        ...base,
        icon: CircleXIcon,
        label: command.reason
          ? `Cancelled • ${invocation} — ${command.reason}`
          : `Cancelled • ${invocation}`,
      }
    default:
      return {
        ...base,
        icon: TerminalIcon,
        label: command?.name === 'timeout'
          ? `Triggered • ${invocation}`
          : invocation,
      }
  }
}

export type HiddenChipProps = {
  message: UIMessage
  record?: MessageRecord
  placement: HiddenChipPlacement
}

/** Compact row for a hidden message, styled by its type. */
export function HiddenChip({ message, record, placement }: HiddenChipProps) {
  const presentation = chipPresentation(record)
  const highlightRef = useMessageHighlightRef(message.id)

  const chip = (
    <div
      ref={highlightRef}
      data-slot='hidden-chip'
      data-message-id={message.id}
      data-placement={placement}
      className={cn(
        'w-full min-w-0',
        isTouchDevice() && '[-webkit-touch-callout:none]',
      )}
    >
      <HiddenChipContent
        message={message}
        record={record}
        placement={placement}
        presentation={presentation}
      />
    </div>
  )

  return (
    <HiddenChipMenu
      message={message}
      record={record}
      presentation={presentation}
    >
      {chip}
    </HiddenChipMenu>
  )
}

/** Context menu for copying or deleting a single hidden note message. */
export function HiddenChipMenu({
  message,
  record,
  presentation,
  children,
}: {
  message: UIMessage
  record?: MessageRecord
  presentation: ChipPresentation
  children: React.ReactElement
}) {
  const session = useActiveSession()
  const profile = useUserProfile()
  const confirm = useConfirmDeletion()
  const canMutate = canMutateMessage(message, record, session, profile)
  const handleHighlightOpenChange = useMessageHighlightMenu(message.id)

  if (!canMutate) return children

  return (
    <ContextMenu onOpenChange={handleHighlightOpenChange}>
      <ContextMenu.Trigger>{children}</ContextMenu.Trigger>
      <ContextMenu.Content>
        <ContextMenu.Item
          onSelect={() => {
            void writeClipboardText(
              presentation.copyText ?? extractTextFromMessage(message),
            ).catch((error) => toastError(error, 'Failed to copy content'))
          }}
        >
          <CopyIcon />
          Copy Content
        </ContextMenu.Item>
        <ContextMenu.Separator />
        <ContextMenu.Item
          variant='destructive'
          onSelect={() =>
            confirm({
              kind: 'message',
              messageId: message.id,
              noun: presentation.noun,
              label: 'Delete',
            })}
        >
          <Trash2Icon />
          Delete
        </ContextMenu.Item>
      </ContextMenu.Content>
    </ContextMenu>
  )
}

function HiddenChipContent({
  message,
  record,
  placement,
  presentation,
}: HiddenChipProps & { presentation: ChipPresentation }) {
  const [open, setOpen] = useNoteExpansion(noteContentKey(message.id))
  const { icon: Icon, label } = presentation
  const grouped = placement === 'grouped'

  return (
    <CollapsibleBlock
      label={label}
      leadingIcon={<Icon className='text-muted-foreground size-3.5 shrink-0' />}
      open={open}
      onOpenChange={setOpen}
      dense
      surface={grouped ? 'inset-row' : 'inset'}
    >
      <div
        className='wrap-anywhere select-text'
        style={{
          fontFamily: 'var(--chat-font-family)',
          fontSize: 'var(--chat-font-size)',
        }}
      >
        <HiddenNoteContent message={message} record={record} />
      </div>
    </CollapsibleBlock>
  )
}
