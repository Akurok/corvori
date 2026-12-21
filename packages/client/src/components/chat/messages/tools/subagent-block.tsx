import { ExternalLinkIcon } from '@/components/ui/icons'
import { hasToolFailed } from '@/lib/chat/parts'
import { sessionPath } from '@/lib/chat/paths'
import { abbreviateNumber } from '@/lib/utils'
import { api } from '@cv/convex/_generated/api'
import type { Id } from '@cv/convex/_generated/dataModel'
import { useQuery } from 'convex/react'
import { useLocation } from 'wouter'

import type { ToolRendererProps } from './tool-part-block'
import { ToolShell } from './tool-shell'

type Launch = {
  subagentSessionId?: Id<'sessions'>
  subagentTitle?: string
  input?: { title?: string; agent_name?: string }
}

export function SubagentBlock({ part, messageId, forceError }: ToolRendererProps) {
  const [, navigate] = useLocation()
  const { subagentSessionId: id, subagentTitle, input } = part as Launch
  const live = useQuery(api.subagents.watch, id ? { sessionId: id } : 'skip')
  const failed = hasToolFailed(part, forceError)
  const title = live?.title ?? subagentTitle ?? input?.title ?? input?.agent_name
  const action = failed ? 'Launch' : id ? 'Launched' : 'Launching'
  const status = live?.status === 'awaiting_approval'
    ? 'Approval'
    : live?.status
    ? 'Running'
    : live
    ? 'Done'
    : undefined

  return (
    <ToolShell
      data-slot='subagent-block'
      part={part}
      messageId={messageId}
      forceError={forceError}
      onLabelClick={id ? () => navigate(sessionPath(id)) : undefined}
      shimmer={!failed && Boolean(live?.status)}
      label={
        <span className='flex min-w-0 items-center gap-2'>
          <span className='truncate' title={title}>
            {action}
            {title && `: ${title}`}
          </span>
          {status && (
            <span className='shrink-0 font-mono text-[10px] uppercase'>{status}</span>
          )}
          {live?.tokens != null && (
            <span className='shrink-0 font-normal tabular-nums'>
              {abbreviateNumber(live.tokens)} tokens
            </span>
          )}
          {id && <ExternalLinkIcon className='size-3 shrink-0' />}
        </span>
      }
    />
  )
}
