import { useReasoningOpen } from '@/hooks/chat/reasoning-collapsible'
import { useReasoningLabel } from '@/hooks/chat/reasoning-label'
import type { ReasoningPart } from '@cv/convex/model/chat/types'
import { BrainIcon } from '@/components/ui/icons'

import { CollapsibleBlock } from './collapsible-block'
import { SmoothText } from './smooth-text'

export type ReasoningBlockProps = {
  part: ReasoningPart
  messageId: string
  segmentIndex: number
  groupIndex: number
  inWorkGroup?: boolean
  version?: number
}

export function ReasoningBlock({
  part,
  messageId,
  segmentIndex,
  groupIndex,
  inWorkGroup,
  version,
}: ReasoningBlockProps) {
  const { label, isStreaming } = useReasoningLabel(part)
  const [open, onOpenChange] = useReasoningOpen(
    messageId,
    segmentIndex,
    groupIndex,
    version,
  )

  if (!part.text) return null

  return (
    <CollapsibleBlock
      data-slot='reasoning-block'
      label={label}
      leadingIcon={
        <BrainIcon
          aria-hidden='true'
          className='text-muted-foreground size-3.5 shrink-0'
        />
      }
      shimmer={isStreaming}
      open={open}
      onOpenChange={onOpenChange}
      dense
      surface={inWorkGroup ? 'inset-row' : 'inset'}
    >
      <div
        className='wrap-break-word whitespace-pre-wrap opacity-70'
        style={{
          fontFamily: 'var(--chat-font-family)',
          fontSize: 'var(--chat-font-size)',
        }}
      >
        <SmoothText part={part} />
      </div>
    </CollapsibleBlock>
  )
}
