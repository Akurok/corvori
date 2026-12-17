import { Accordion, RippleButton } from '@/components/ui'
import { useCollapsible } from '@/hooks/chat/collapsible'
import { useReasoningGroupLabel, useReasoningLabel } from '@/hooks/chat/reasoning-label'
import type { MessageRecord, MessageRole } from '@/lib/chat'
import type { MessageRow } from '@/lib/chat/rows'
import { cn } from '@/lib/utils'
import type { ReasoningPart } from '@cv/convex/model/chat/types'
import type { UIMessage } from 'ai'
import { useCallback, useEffect, useId, useMemo, useRef } from 'react'

import { CollapsibleContent } from './collapsible-block'
import { HeaderThoughtMenu } from './context-menu/header-thought-menu'
import { useGrowOnly } from './grow-only'
import { MessageHeader, type MessageHeaderProps, type MessageSender } from './message-header'
import { useMessageHighlightRef } from './message-highlight-context'
import { useMessageList } from './message-list/message-list-context'
import { SmoothText } from './smooth-text'

export type HeaderThought = {
  part: ReasoningPart
  message: UIMessage
  record?: MessageRecord
  segmentIndex: number
  groupIndex: number
  canMutate: boolean
}

export type ReasoningHeaderProps = {
  recalledMemories?: MessageHeaderProps['recalledMemories']
  openKey: string
  sender: MessageSender
  role: MessageRole
  avatarRef?: React.Ref<HTMLDivElement>
  timestamp?: number
  row: Extract<MessageRow, { kind: 'header' }>
  thoughts: readonly HeaderThought[]
}

export function ReasoningHeader({
  sender,
  openKey,
  recalledMemories,
  role,
  avatarRef,
  timestamp,
  row,
  thoughts,
}: ReasoningHeaderProps) {
  const contentId = useId()
  const contentRef = useRef<HTMLDivElement | null>(null)
  const parts = useMemo(() => thoughts.map((item) => item.part), [thoughts])
  const { label, isStreaming } = useReasoningGroupLabel(parts)
  const [open, setOpen] = useCollapsible(openKey)
  const messageList = useMessageList()

  const latest = thoughts.at(-1)!
  const visibleThoughts = useMemo(
    () => thoughts.filter((item) => item.part.text.trim().length > 0),
    [thoughts],
  )
  const hasText = visibleThoughts.length > 0
  const showBody = open && hasText
  const single = visibleThoughts.length <= 1
  const primary = visibleThoughts.length === 1 ? visibleThoughts[0]! : latest

  const combinedCopyText = useMemo(
    () => visibleThoughts.map((item) => item.part.text).join('\n\n'),
    [visibleThoughts],
  )

  const surfaceHighlightRef = useMessageHighlightRef(
    showBody
      ? {
        messageId: primary.message.id,
        segmentIndex: primary.segmentIndex,
        groupIndex: primary.groupIndex,
        surface: 'header',
      }
      : null,
  )
  const toggleHighlightRef = useMessageHighlightRef(
    showBody
      ? null
      : {
        messageId: primary.message.id,
        segmentIndex: primary.segmentIndex,
        groupIndex: primary.groupIndex,
        surface: 'header',
        fit: 'surface',
      },
  )

  // Re-measure retained height when the header switches or adds thoughts.
  const release = useGrowOnly()?.release
  useEffect(() => {
    release?.()
  }, [
    thoughts.length,
    latest.message.id,
    latest.segmentIndex,
    latest.groupIndex,
    release,
  ])

  const toggle = useCallback(() => {
    setOpen(!open)
    messageList?.onLayoutChange()
  }, [open, setOpen, messageList])

  return (
    <HeaderThoughtMenu
      message={primary.message}
      record={primary.record}
      row={row}
      part={primary.part}
      segmentIndex={primary.segmentIndex}
      groupIndex={primary.groupIndex}
      canMutate={primary.canMutate}
      copyText={single ? undefined : combinedCopyText}
      allowDelete={single}
      contentRef={single ? contentRef : undefined}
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
          {single && visibleThoughts[0]
            ? (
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
                    key={`${visibleThoughts[0].message.id}:${
                      visibleThoughts[0].segmentIndex
                    }:${visibleThoughts[0].groupIndex}`}
                    part={visibleThoughts[0].part}
                  />
                </div>
              </div>
            )
            : (
              <div className='flex flex-col gap-3 pt-2'>
                {visibleThoughts.map((thought, index) => (
                  <HeaderThoughtItem
                    key={`${thought.message.id}:${thought.segmentIndex}:${thought.groupIndex}`}
                    row={row}
                    thought={thought}
                    divided={index > 0}
                  />
                ))}
              </div>
            )}
        </CollapsibleContent>
      </div>
    </HeaderThoughtMenu>
  )
}

function HeaderThoughtItem({
  row,
  thought,
  divided,
}: {
  row: Extract<MessageRow, { kind: 'header' }>
  thought: HeaderThought
  divided: boolean
}) {
  const contentRef = useRef<HTMLDivElement | null>(null)
  const { label, isStreaming } = useReasoningLabel(thought.part)
  const highlightRef = useMessageHighlightRef({
    messageId: thought.message.id,
    segmentIndex: thought.segmentIndex,
    groupIndex: thought.groupIndex,
    surface: 'header',
  })

  return (
    <HeaderThoughtMenu
      message={thought.message}
      record={thought.record}
      row={row}
      part={thought.part}
      segmentIndex={thought.segmentIndex}
      groupIndex={thought.groupIndex}
      canMutate={thought.canMutate}
      contentRef={contentRef}
    >
      <div
        ref={highlightRef}
        className={cn(divided && 'border-border/50 border-t pt-3')}
      >
        <div
          className={cn(
            'mb-1 text-[11px] tabular-nums',
            isStreaming ? 'text-shimmer' : 'text-muted-foreground/70',
          )}
        >
          {label}
        </div>
        <div
          ref={contentRef}
          data-slot='reasoning-content'
          className='wrap-break-word whitespace-pre-wrap opacity-70'
          style={{
            fontFamily: 'var(--chat-font-family)',
            fontSize: 'var(--chat-font-size)',
          }}
        >
          <SmoothText part={thought.part} />
        </div>
      </div>
    </HeaderThoughtMenu>
  )
}
