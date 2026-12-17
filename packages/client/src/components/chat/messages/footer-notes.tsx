import { Accordion, RippleButton } from '@/components/ui'
import { type IconComponent, NotepadTextIcon } from '@/components/ui/icons'
import { useChatMessage } from '@/hooks/chat'
import type { FooterNotes } from '@/lib/chat/rows'

import { chipPresentation, HiddenChip, HiddenChipMenu } from './hidden-chip'
import { HiddenNoteContent } from './hidden-note-content'
import { NoteGroupMenu } from './note-group-block'

type FooterNotesTriggerProps = {
  notes: FooterNotes
  open: boolean
  contentId: string
  onToggle: () => void
}

/** Inline footer trigger for trailing notes, mirroring ReasoningHeader. */
export function FooterNotesTrigger({
  notes,
  open,
  contentId,
  onToggle,
}: FooterNotesTriggerProps) {
  if (notes.messageIds.length === 1) {
    return (
      <SingleFooterNoteTrigger
        messageId={notes.messageIds[0]!}
        open={open}
        contentId={contentId}
        onToggle={onToggle}
      />
    )
  }

  const count = notes.messageIds.length
  const label = `${count} notes`

  return (
    <NoteGroupMenu messageIds={notes.messageIds}>
      <FooterTriggerButton
        icon={NotepadTextIcon}
        label={label}
        open={open}
        contentId={contentId}
        onToggle={onToggle}
      />
    </NoteGroupMenu>
  )
}

function SingleFooterNoteTrigger({
  messageId,
  open,
  contentId,
  onToggle,
}: {
  messageId: string
  open: boolean
  contentId: string
  onToggle: () => void
}) {
  const { message, messageMeta } = useChatMessage(messageId)
  const presentation = chipPresentation(messageMeta)
  const button = (
    <FooterTriggerButton
      icon={presentation.icon}
      label={presentation.label}
      open={open}
      contentId={contentId}
      onToggle={onToggle}
    />
  )

  if (!message) return button

  return (
    <HiddenChipMenu
      message={message}
      record={messageMeta}
      presentation={presentation}
    >
      {button}
    </HiddenChipMenu>
  )
}

function FooterTriggerButton({
  icon: Icon,
  label,
  open,
  contentId,
  onToggle,
}: {
  icon: IconComponent
  label: string
  open: boolean
  contentId: string
  onToggle: () => void
}) {
  return (
    <RippleButton
      variant='stealth'
      size={null}
      onClick={onToggle}
      aria-expanded={open}
      aria-controls={contentId}
      aria-label={`${open ? 'Collapse' : 'Expand'} ${label}`}
      data-slot='footer-notes-trigger'
      className='-mx-1.5 -my-1 flex min-h-0 min-w-0 shrink items-center justify-start gap-0 overflow-clip rounded-lg px-1.5 py-1 text-left'
    >
      <Icon className='text-muted-foreground/80 mr-1.5 size-3.5 shrink-0' />
      <span className='text-muted-foreground/80 min-w-0 truncate text-xs font-normal'>
        {label}
      </span>
      <span className='chat-reasoning-header-chevron shrink-0'>
        <Accordion.Icon
          aria-hidden
          isExpanded={open}
          className='text-muted-foreground size-3.5 shrink-0'
        />
      </span>
    </RippleButton>
  )
}

/** Expanded note body rendered inside the footer surface. */
export function FooterNotesContent({ notes }: { notes: FooterNotes }) {
  if (notes.messageIds.length === 1) {
    return <SingleFooterNoteBody messageId={notes.messageIds[0]!} />
  }

  return (
    <div data-slot='footer-notes-list' className='flex flex-col gap-0.5 pt-2.5'>
      {notes.messageIds.map((id) => <FooterNoteChip key={id} messageId={id} />)}
    </div>
  )
}

function SingleFooterNoteBody({ messageId }: { messageId: string }) {
  const { message, messageMeta } = useChatMessage(messageId)
  if (!message) return null

  return (
    <div
      data-slot='footer-note-content'
      data-message-id={messageId}
      className='pt-3 wrap-anywhere select-text'
      style={{
        fontFamily: 'var(--chat-font-family)',
        fontSize: 'var(--chat-font-size)',
      }}
    >
      <HiddenNoteContent message={message} record={messageMeta} />
    </div>
  )
}

function FooterNoteChip({ messageId }: { messageId: string }) {
  const { message, messageMeta } = useChatMessage(messageId)
  if (!message) return null

  return <HiddenChip message={message} record={messageMeta} placement='inline' />
}
