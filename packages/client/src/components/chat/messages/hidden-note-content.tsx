import { MarkdownRenderer } from '@/components/markdown/renderer'
import { Callout, type CalloutTone } from '@/components/ui'
import { BellIcon, type IconComponent, NotepadTextIcon } from '@/components/ui/icons'
import { useMathMode } from '@/hooks/chat/resolved-settings'
import type { MathMode } from '@/lib/chat'
import { extractTextFromMessage, messageExtra } from '@/lib/chat/messages'
import { type NoteBlockTag, type NoteSegment, parseNoteBlocks } from '@/lib/chat/note-blocks'
import type { MessageRecord } from '@/lib/chat/types'
import type { MessageExtra } from '@cv/convex/model/chat/types'
import type { UIMessage } from 'ai'
import { useMemo } from 'react'

type HiddenNoteContentProps = {
  message: UIMessage
  record?: MessageRecord
}

type NoteBlockMeta = {
  label: string
  tone: CalloutTone
  icon: IconComponent
}

const NOTE_BLOCK_META: Record<NoteBlockTag, NoteBlockMeta> = {
  'system-note': {
    label: 'System note',
    tone: 'neutral',
    icon: NotepadTextIcon,
  },
  'system-reminder': {
    label: 'System reminder',
    tone: 'warning',
    icon: BellIcon,
  },
}

/** Displays stored note text, or details for commands that carry no parts. */
export function HiddenNoteContent({ message, record }: HiddenNoteContentProps) {
  const mathMode = useMathMode()
  const text = extractTextFromMessage(message)
  const segments = useMemo(() => parseNoteBlocks(text), [text])
  const command = messageExtra(record, 'command')

  if (command?.source === 'contextWindow') {
    return <p>The estimated input reached the model’s compaction threshold.</p>
  }

  if (command && !text.trim()) return <CommandFallback command={command} />
  if (!text.trim()) return <p className='text-muted-foreground'>No content.</p>

  return <NoteSegments segments={segments} mathMode={mathMode} />
}

function CommandFallback({ command }: { command: MessageExtra['command'] }) {
  return (
    <div className='space-y-2 wrap-anywhere whitespace-pre-wrap'>
      <p>
        /{command.name}
        {command.argument ? ` ${command.argument}` : ''}
      </p>
      <p>Status: {command.status}</p>
      {command.error && <p>{command.error}</p>}
      {command.reason && <p>{command.reason}</p>}
    </div>
  )
}

function NoteSegments({
  segments,
  mathMode,
}: {
  segments: NoteSegment[]
  mathMode: MathMode
}) {
  if (segments.length === 1 && segments[0]!.kind === 'text') {
    return (
      <MarkdownRenderer enableBreaks mathMode={mathMode}>
        {segments[0]!.content}
      </MarkdownRenderer>
    )
  }

  return (
    <div className='space-y-3'>
      {segments.map((segment, index) => {
        if (segment.kind === 'text') {
          return (
            <MarkdownRenderer key={index} enableBreaks mathMode={mathMode}>
              {segment.content}
            </MarkdownRenderer>
          )
        }

        const { label, tone, icon: Icon } = NOTE_BLOCK_META[segment.tag]
        return (
          <Callout key={index} tone={tone} label={label} icon={<Icon />}>
            <MarkdownRenderer enableBreaks mathMode={mathMode}>
              {segment.content}
            </MarkdownRenderer>
          </Callout>
        )
      })}
    </div>
  )
}
