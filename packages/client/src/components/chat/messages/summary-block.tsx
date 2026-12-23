import { NotepadTextIcon } from '@/components/ui/icons'
import { isMessageStreaming } from '@/lib/chat'
import type { MessageRow } from '@/lib/chat/rows'
import { isTextUIPart } from '@/lib/chat/ui-parts'
import type { UIMessage } from 'ai'
import type { ReactNode } from 'react'

import { ContextDivider } from './context-divider'
import { EditableText } from './editor/editable-text'
import { useHeaderThoughts } from './header-thoughts'
import { ReasoningDisclosure } from './reasoning-header'
import { SmoothText } from './smooth-text'
import { TranscriptPreview } from './transcript-preview'

type SummaryWithReasoningProps = { message: UIMessage; row: MessageRow }

export function SummaryWithReasoning({ message, row }: SummaryWithReasoningProps) {
  const thoughts = useHeaderThoughts(row.reasoning)
  if (!thoughts.length) return <SummaryBlock message={message} />

  return (
    <ReasoningDisclosure
      row={row}
      thoughts={thoughts}
      openKey={`${message.id}:v${
        thoughts[0].record?.selectedVersion ?? 1
      }:summary-reasoning`}
    >
      {({ trigger, body }) => (
        <SummaryBlock message={message} action={trigger} reasoning={body} />
      )}
    </ReasoningDisclosure>
  )
}

type SummaryBlockProps = {
  message: UIMessage
  action?: ReactNode
  reasoning?: ReactNode
}

export function SummaryBlock({ message, action, reasoning }: SummaryBlockProps) {
  const isStreaming = isMessageStreaming(message)
  const textPart = message.parts.find(isTextUIPart)
  if (!textPart && !action) return null

  const label = isStreaming ? 'Summarizing…' : 'Summary'

  return (
    <>
      <TranscriptPreview
        data-slot='summary-block'
        openKey={message.id}
        label={label}
        headerAction={action && <div className='shrink-0 pr-3'>{action}</div>}
        belowHeader={reasoning && (
          <div className='px-(--message-background-padding-inline)'>{reasoning}</div>
        )}
        shimmer={isStreaming}
        leadingIcon={
          <NotepadTextIcon aria-hidden className='text-muted-foreground size-3.5' />
        }
      >
        {textPart && (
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
        )}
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
