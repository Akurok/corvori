import { NotepadTextIcon } from '@/components/ui/icons'
import { isMessageStreaming } from '@/lib/chat'
import { isTextUIPart } from '@/lib/chat/ui-parts'
import type { UIMessage } from 'ai'

import { ContextDivider } from './context-divider'
import { EditableText } from './editor/editable-text'
import { SmoothText } from './smooth-text'
import { TranscriptPreview } from './transcript-preview'

export function SummaryBlock({ message }: { message: UIMessage }) {
  const isStreaming = isMessageStreaming(message)
  const textPart = message.parts.find(isTextUIPart)
  if (!textPart) return null

  const label = isStreaming ? 'Summarizing…' : 'Summary'

  return (
    <>
      <TranscriptPreview
        data-slot='summary-block'
        openKey={message.id}
        label={label}
        shimmer={isStreaming}
        leadingIcon={
          <NotepadTextIcon aria-hidden className='text-muted-foreground size-3.5' />
        }
      >
        <EditableText
          data-slot='summary-block'
          part={textPart}
          className='opacity-85'
          style={{
            fontFamily: 'var(--chat-font-family)',
            fontSize: 'var(--chat-font-size)',
          }}
        >
          <SmoothText part={textPart} />
        </EditableText>
      </TranscriptPreview>
      {!isStreaming && (
        <ContextDivider
          label='Compacted'
          className='mt-(--message-compact-block-gap)'
        />
      )}
    </>
  )
}
