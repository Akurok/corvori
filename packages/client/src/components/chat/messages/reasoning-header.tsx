import { Accordion, RippleButton } from '@/components/ui'
import { useCollapsible } from '@/hooks/chat/collapsible'
import { useReasoningLabel } from '@/hooks/chat/reasoning-label'
import type { MessageRecord, MessageRole } from '@/lib/chat'
import type { MessageRow } from '@/lib/chat/rows'
import { cn } from '@/lib/utils'
import type { ReasoningPart } from '@cv/convex/model/chat/types'
import type { UIMessage } from 'ai'
import { useCallback, useEffect, useId, useRef } from 'react'

import { CollapsibleContent } from './collapsible-block'
import { HeaderThoughtMenu } from './context-menu/header-thought-menu'
import { useGrowOnly } from './grow-only'
import { MessageHeader, type MessageHeaderProps, type MessageSender } from './message-header'
import { useMessageHighlightRef } from './message-highlight-context'
import { useMessageList } from './message-list/message-list-context'
import { SmoothText } from './smooth-text'

export type ReasoningHeaderProps = {
  recalledMemories?: MessageHeaderProps['recalledMemories']
  openKey: string
  sender: MessageSender
  role: MessageRole
  avatarRef?: React.Ref<HTMLDivElement>
  timestamp?: number
  part: ReasoningPart
  message: UIMessage
  record?: MessageRecord
  row: Extract<MessageRow, { kind: 'header' }>
  canMutate: boolean
  segmentIndex: number
  groupIndex: number
}

export function ReasoningHeader({
  sender,
  openKey,
  recalledMemories,
  role,
  avatarRef,
  timestamp,
  part,
  message,
  record,
  row,
  canMutate,
  segmentIndex,
  groupIndex,
}: ReasoningHeaderProps) {
  const contentId = useId()
  const contentRef = useRef<HTMLDivElement | null>(null)
  const { label, isStreaming } = useReasoningLabel(part)
  const [open, setOpen] = useCollapsible(openKey)
  const messageList = useMessageList()
  const messageId = message.id

  const hasText = part.text.trim().length > 0
  const showBody = open && hasText

  const surfaceHighlightRef = useMessageHighlightRef(
    showBody
      ? { messageId, segmentIndex, groupIndex, surface: 'header' }
      : null,
  )
  const toggleHighlightRef = useMessageHighlightRef(
    showBody
      ? null
      : { messageId, segmentIndex, groupIndex, surface: 'header', fit: 'surface' },
  )

  // Re-measure retained height when the header switches to another thought.
  const release = useGrowOnly()?.release
  useEffect(() => {
    release?.()
  }, [messageId, segmentIndex, groupIndex, release])

  const toggle = useCallback(() => {
    setOpen(!open)
    messageList?.onLayoutChange()
  }, [open, setOpen, messageList])

  return (
    <HeaderThoughtMenu
      message={message}
      record={record}
      row={row}
      part={part}
      segmentIndex={segmentIndex}
      groupIndex={groupIndex}
      canMutate={canMutate}
      contentRef={contentRef}
    >
      <div
        ref={surfaceHighlightRef}
        data-slot='reasoning-surface'
        data-open={showBody}
        className='data-[open=true]:bg-m3-surface-container-low data-[open=true]:ring-border w-full rounded-2xl ring-1 ring-transparent transition-[padding,box-shadow,background-color,--gutter-inset] duration-200 ease-in-out ring-inset data-[open=true]:px-3 data-[open=true]:py-2 data-[open=true]:[--gutter-inset:--spacing(3)] motion-reduce:transition-none'
      >
        <MessageHeader
          sender={sender}
          recalledMemories={recalledMemories}
          role={role}
          avatarRef={avatarRef}
          timestamp={timestamp}
          gutter
          extra={
            <RippleButton
              ref={toggleHighlightRef}
              variant={hasText ? 'stealth' : 'plain'}
              size={null}
              onClick={hasText ? toggle : undefined}
              aria-expanded={showBody}
              aria-controls={hasText ? contentId : undefined}
              aria-label='Toggle latest thinking'
              data-slot='reasoning-highlight'
              className={cn(
                '-mx-1.5 -my-1 flex min-h-0 min-w-0 shrink items-center justify-start gap-0 overflow-clip rounded-lg px-1.5 py-1 text-left',
                !hasText && 'pointer-events-none',
              )}
            >
              <span
                className={cn(
                  'min-w-0 text-xs wrap-anywhere',
                  isStreaming ? 'text-shimmer' : 'text-muted-foreground',
                )}
              >
                {label}
              </span>
              {hasText && (
                <span className='chat-reasoning-header-chevron shrink-0'>
                  <Accordion.Icon
                    aria-hidden
                    isExpanded={open}
                    className='text-muted-foreground size-3.5 shrink-0'
                  />
                </span>
              )}
            </RippleButton>
          }
        />
        <CollapsibleContent open={showBody} id={contentId}>
          <div className='pt-2'>
            <div
              ref={contentRef}
              data-slot='reasoning-content'
              className='wrap-break-word whitespace-pre-wrap opacity-70'
              style={{
                fontFamily: 'var(--chat-font-family)',
                fontSize: 'var(--chat-font-size)',
              }}
            >
              <SmoothText
                key={`${messageId}:${segmentIndex}:${groupIndex}`}
                part={part}
              />
            </div>
          </div>
        </CollapsibleContent>
      </div>
    </HeaderThoughtMenu>
  )
}
