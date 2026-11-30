import { MarkdownRenderer } from '@/components/markdown/renderer'
import {
  useActiveSession,
  useMathMode,
  useStreamProcessingMessageId,
} from '@/hooks/chat'
import { useScrollIntoView } from '@/hooks/chat/scroll-into-view'
import type { SourceMessagePart } from '@/lib/chat/combine'
import { hasToolFailed } from '@/lib/chat/parts'
import { api } from '@cv/convex/_generated/api'
import {
  EDIT_PLAN_TOOL_NAME,
  ENTER_PLAN_MODE_TOOL_NAME,
  EXIT_PLAN_MODE_TOOL_NAME,
  WRITE_PLAN_TOOL_NAME,
} from '@cv/core/const'
import type { ToolUIPart } from 'ai'
import { useQuery } from 'convex/react'
import { useLayoutEffect, useRef } from 'react'

import { useMessageList } from '../message-list/message-list-context'
import { ToolShell, useToolPart } from './tool-shell'

const PLAN_TOOL_LABELS: Record<string, string> = {
  [WRITE_PLAN_TOOL_NAME]: 'Write plan',
  [EDIT_PLAN_TOOL_NAME]: 'Edit plan',
  [ENTER_PLAN_MODE_TOOL_NAME]: 'Enter plan mode',
  [EXIT_PLAN_MODE_TOOL_NAME]: 'Present plan',
}

const PRE_APPROVAL_STATES: ReadonlySet<string> = new Set([
  'input-streaming',
  'input-available',
  'approval-requested',
])

export function PlanBlock({
  part,
  messageId,
  forceError,
}: {
  part: ToolUIPart
  messageId: string
  forceError?: boolean
}) {
  const toolName = part.type.slice('tool-'.length)
  const session = useActiveSession()
  const { isAwaitingApproval } = useToolPart(part, messageId, forceError)
  const processingMessageId = useStreamProcessingMessageId()
  const plan = useQuery(
    api.plans.get,
    session && toolName === EXIT_PLAN_MODE_TOOL_NAME
      ? { sessionId: session._id }
      : 'skip',
  )
  const edits = (part.input as { edits?: unknown[] } | undefined)?.edits
  const editCount = toolName === EDIT_PLAN_TOOL_NAME ? (edits?.length ?? 0) : 0

  const showPlan =
    toolName === EXIT_PLAN_MODE_TOOL_NAME &&
    plan &&
    !hasToolFailed(part, forceError)
  if (showPlan) {
    const sourceMessageId =
      (part as SourceMessagePart).sourceMessageId ?? messageId

    const expectsApproval =
      processingMessageId === sourceMessageId &&
      PRE_APPROVAL_STATES.has(part.state) &&
      plan.status !== 'approved' &&
      !!plan.content.trim()

    return (
      <PresentedPlan
        content={plan.content}
        reveal={isAwaitingApproval}
        holdFollow={expectsApproval}
      />
    )
  }

  return (
    <ToolShell
      data-slot="plan-block"
      part={part}
      messageId={messageId}
      forceError={forceError}
      label={
        <span className="text-foreground font-medium">
          {PLAN_TOOL_LABELS[toolName] ?? toolName}
          {editCount > 0 && (
            <span className="text-muted-foreground font-normal">
              {' '}
              ({editCount} {editCount === 1 ? 'change' : 'changes'})
            </span>
          )}
        </span>
      }
    />
  )
}

function PresentedPlan({
  content,
  reveal,
  holdFollow,
}: {
  content: string
  reveal: boolean
  holdFollow: boolean
}) {
  const mathMode = useMathMode()
  const blockRef = useRef<HTMLDivElement>(null)
  const messageList = useMessageList()

  const releaseFollow = messageList?.releaseFollow
  // Release the follow before paint
  useLayoutEffect(() => {
    if (holdFollow) releaseFollow?.()
  }, [holdFollow, releaseFollow])

  useScrollIntoView({ active: reveal, blockRef })

  return (
    <div
      ref={blockRef}
      data-slot="plan-block"
      className="bg-m3-surface-container-low w-full rounded-xl border p-4 select-text"
    >
      <MarkdownRenderer mathMode={mathMode}>{content}</MarkdownRenderer>
    </div>
  )
}
