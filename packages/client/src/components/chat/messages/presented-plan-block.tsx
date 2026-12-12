import { MarkdownRenderer } from '@/components/markdown/renderer'
import { FileTextIcon } from '@/components/ui/icons'
import { useMathMode } from '@/hooks/chat'
import { useScrollIntoView } from '@/hooks/chat/scroll-into-view'
import { useToolOutput } from '@/hooks/chat/tool-output'
import type { PresentedPlan } from '@/lib/chat/presented-plan'
import { readApprovedPlan } from '@cv/core/utils/presented-plan'
import type { ToolUIPart } from 'ai'
import { useLayoutEffect, useRef } from 'react'

import { useMessageList } from './message-list/message-list-context'
import { LoadFullOutput } from './tools/load-full-output'
import { useToolPart } from './tools/tool-shell'
import { TranscriptPreview } from './transcript-preview'

type PlanCallProps = { part: ToolUIPart; messageId: string }
type PresentedPlanBlockProps = PlanCallProps & {
  plan: PresentedPlan
  openKey: string
}

/** Displays the reviewed plan separately from the work that produced it. */
export function PresentedPlanBlock({
  part,
  messageId,
  plan,
  openKey,
}: PresentedPlanBlockProps) {
  const { isAwaitingApproval } = useToolPart(part, messageId)
  const blockRef = useRef<HTMLDivElement>(null)
  const releaseFollow = useMessageList()?.releaseFollow

  useLayoutEffect(() => {
    if (isAwaitingApproval) releaseFollow?.()
  }, [isAwaitingApproval, releaseFollow])
  useScrollIntoView({ active: isAwaitingApproval, blockRef })

  return (
    <TranscriptPreview
      ref={blockRef}
      data-slot='plan-block'
      openKey={openKey}
      label='Plan'
      leadingIcon={
        <FileTextIcon aria-hidden className='text-muted-foreground size-3.5' />
      }
    >
      {plan.kind === 'markdown'
        ? <PlanMarkdown content={plan.content} />
        : <StoredPlan part={part} messageId={messageId} />}
    </TranscriptPreview>
  )
}

function PlanMarkdown({ content }: { content: string }) {
  const mathMode = useMathMode()
  return <MarkdownRenderer mathMode={mathMode}>{content}</MarkdownRenderer>
}

function StoredPlan({ part, messageId }: PlanCallProps) {
  const { output, truncated, loadFull, loadError } = useToolOutput(
    part,
    messageId,
    { autoLoad: true },
  )
  if (loadError) {
    return (
      <div className='space-y-2'>
        <p role='alert' className='text-destructive text-xs'>{loadError}</p>
        <LoadFullOutput onLoad={loadFull} loading={false} />
      </div>
    )
  }
  if (truncated) return <p role='status' className='text-xs'>Loading plan…</p>
  const content = readApprovedPlan(output)
  return content
    ? <PlanMarkdown content={content} />
    : <p className='text-muted-foreground text-xs'>Plan content is unavailable.</p>
}
