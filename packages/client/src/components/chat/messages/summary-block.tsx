import { useCollapsible } from '@/hooks/chat/collapsible'
import { isMessageStreaming } from '@/lib/chat'
import type { UIMessage } from 'ai'
import { isTextUIPart } from 'ai'

import { CollapsibleBlock } from './collapsible-block'
import { ContextDivider } from './context-divider'
import { EditableText } from './editor/editable-text'
import { SmoothText } from './smooth-text'

export function SummaryBlock({ message }: { message: UIMessage }) {
  const isStreaming = isMessageStreaming(message)
  const [open, onOpenChange] = useCollapsible(message.id)
  const textPart = message.parts.find(isTextUIPart)
  if (!textPart) return null

  const label = isStreaming ? 'Summarizing…' : 'Summary'

  return (
    <CollapsibleBlock
      data-slot="summary-block"
      label={label}
      shimmer={isStreaming}
      open={open}
      onOpenChange={onOpenChange}
      expansionAnchor="top"
      fullWidth
      bodyClassName="px-4 pt-2 pb-4"
      className="bg-muted/50 border-border rounded-2xl border p-0.5"
      labelClassName="text-center w-full"
      floatingChevron
      footer={
        !isStreaming ? (
          <ContextDivider
            label="Compacted"
            className="mt-(--message-compact-block-gap)"
          />
        ) : undefined
      }
    >
      <div
        style={{
          fontFamily: 'var(--chat-font-family)',
          fontSize: 'var(--chat-font-size)',
        }}
      >
        <EditableText
          data-slot="summary-block"
          part={textPart}
          className="opacity-70"
        >
          <SmoothText part={textPart} />
        </EditableText>
      </div>
    </CollapsibleBlock>
  )
}
