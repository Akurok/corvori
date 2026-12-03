import { Accordion, Button } from '@/components/ui'
import { useCollapsible } from '@/hooks/chat/collapsible'
import { useReasoningLabel } from '@/hooks/chat/reasoning-label'
import type { MessageRole } from '@/lib/chat'
import { cn } from '@/lib/utils'
import type { ReasoningPart } from '@cv/convex/model/chat/types'
import { useCallback, useEffect, useRef } from 'react'

import { useGrowOnly } from './grow-only'
import { MessageHeader, type MessageSender, type MessageHeaderProps } from './message-header'
import { useMessageHighlightRef } from './message-highlight-context'
import { useMessageList } from './message-list/message-list-context'
import { SmoothText } from './smooth-text'

export type ReasoningHeaderProps = {
  recalledMemories?: MessageHeaderProps['recalledMemories']
  openKey: string
  sender: MessageSender
  role: MessageRole
  avatarRef?: React.Ref<HTMLDivElement>
  part: ReasoningPart
  messageId: string
  segmentIndex: number
  groupIndex: number
}

export function ReasoningHeader({
  sender,
  openKey,
  recalledMemories,
  role,
  avatarRef,
  part,
  messageId,
  segmentIndex,
  groupIndex,
}: ReasoningHeaderProps) {
  const { label, isStreaming } = useReasoningLabel(part)
  const [open, setOpen] = useCollapsible(openKey)
  const messageList = useMessageList()

  const highlightRef = useMessageHighlightRef({
    messageId,
    segmentIndex,
    groupIndex,
    surface: 'header',
  })

  const hasText = part.text.trim().length > 0
  const showBody = open && hasText

  // Let the enclosing grow-only row shrink back as the body collapses
  const release = useGrowOnly()?.release
  const wasShowing = useRef(showBody)
  useEffect(() => {
    if (wasShowing.current && !showBody) release?.()
    wasShowing.current = showBody
  }, [showBody, release])
  useEffect(() => {
    release?.()
  }, [messageId, segmentIndex, groupIndex, release])

  const toggle = useCallback(() => {
    setOpen(!open)
    messageList?.onLayoutChange()
  }, [open, setOpen, messageList])

  return (
    <div
      ref={showBody ? highlightRef : undefined}
      data-slot="reasoning-surface"
      data-open={showBody}
      className="data-[open=true]:bg-m3-surface-container-low data-[open=true]:border-border w-full border border-transparent transition-[padding,border-radius,border-color,background-color,--gutter-inset] data-[open=true]:rounded-2xl data-[open=true]:px-3 data-[open=true]:py-2 data-[open=true]:[--gutter-inset:--spacing(3)] motion-reduce:transition-none"
    >
      <MessageHeader
        sender={sender}
        recalledMemories={recalledMemories}
        role={role}
        avatarRef={avatarRef}
        labelRef={showBody ? undefined : highlightRef}
        gutter
        extra={
          <Button
            variant="plain"
            size={null}
            onClick={hasText ? toggle : undefined}
            aria-expanded={showBody}
            aria-label="Toggle latest thinking"
            data-slot="reasoning-highlight"
            data-reasoning-address=""
            className="chat-header-focus flex min-h-0 min-w-0 items-center justify-start gap-1 px-2 py-1.5 text-left focus-visible:ring-0"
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
              <Accordion.Icon
                aria-hidden
                isExpanded={open}
                className="chat-collapsible-chevron text-muted-foreground shrink-0"
              />
            )}
          </Button>
        }
      />
      <div
        className={cn(
          'grid transition-[grid-template-rows,opacity] duration-200 ease-in-out',
          showBody ? 'opacity-100' : 'pointer-events-none opacity-0',
        )}
        style={{ gridTemplateRows: showBody ? '1fr' : '0fr' }}
      >
        <div className="min-h-0 overflow-hidden">
          {showBody && (
            <div
              data-reasoning-address=""
              className="pt-2 wrap-break-word whitespace-pre-wrap opacity-70"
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
          )}
        </div>
      </div>
    </div>
  )
}
