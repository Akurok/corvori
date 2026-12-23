import { BotIcon, ExternalLinkIcon } from '@/components/ui/icons'
import type { SubagentReportPart } from '@/lib/chat/parts'
import { sessionPath } from '@/lib/chat/paths'
import { useLocation } from 'wouter'

import { CollapsibleTrigger } from '../messages/collapsible-block'

export function SubagentReportBlock({ part }: { part: SubagentReportPart }) {
  const [, navigate] = useLocation()
  const title = part.title ?? part.agentName

  return (
    <CollapsibleTrigger
      data-slot='subagent-report-block'
      isOpen={false}
      showChevron={false}
      onClick={() => navigate(sessionPath(part.sessionId))}
      title={`Open ${title} · ${part.agentName}`}
      leadingIcon={<BotIcon className='text-muted-foreground size-3.5 shrink-0' />}
      label={
        <span className='flex min-w-0 items-center gap-2'>
          <span className='truncate'>Report from {title}</span>
          {part.status !== 'complete' && (
            <span className='shrink-0 font-mono text-[10px] uppercase'>
              {part.status}
            </span>
          )}
          <ExternalLinkIcon className='size-3 shrink-0' />
        </span>
      }
    />
  )
}
