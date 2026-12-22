import { NetworkIcon } from '@/components/ui/icons'
import { useToolExpansion } from '@/hooks/chat/tool-expansion'
import type { ToolUIPart } from 'ai'

import { CollapsibleBlock } from '../collapsible-block'
import { SubagentBlock } from './subagent-block'

type SubagentGroupProps = {
  messageId: string
  parts: ToolUIPart[]
  toolErrors?: string[]
}

export function SubagentGroupBlock({
  messageId,
  parts,
  toolErrors,
}: SubagentGroupProps) {
  const [open, setOpen] = useToolExpansion(
    JSON.stringify(['launches', messageId, parts[0]?.toolCallId]),
  )
  const count = parts.length

  return (
    <CollapsibleBlock
      data-slot='subagent-group'
      open={open ?? false}
      onOpenChange={setOpen}
      surface='inset'
      triggerClassName='chat-summary-row bg-m3-surface-container-low border aria-expanded:border-transparent'
      leadingIcon={<NetworkIcon className='text-muted-foreground size-3.5 shrink-0' />}
      label={`Launched ${count} ${count === 1 ? 'sub-agent' : 'sub-agents'}`}
    >
      {parts.map((part) => (
        <SubagentBlock
          key={part.toolCallId}
          messageId={messageId}
          part={part}
          forceError={toolErrors?.includes(part.toolCallId)}
        />
      ))}
    </CollapsibleBlock>
  )
}
