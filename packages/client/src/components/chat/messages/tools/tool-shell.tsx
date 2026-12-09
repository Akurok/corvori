import {
  useStreamAwaitingApproval,
  useStreamProcessingMessageId,
  useStreamStore,
} from '@/hooks/chat'
import { useToolExpansion } from '@/hooks/chat/tool-expansion'
import type { SourceMessagePart } from '@/lib/chat/combine'
import {
  getToolErrorText,
  getToolStatus,
  hasToolFailed,
} from '@/lib/chat/parts'
import { toolBlockKey } from '@/lib/chat/tool-expansion'
import type { ToolUIPart } from 'ai'
import { Children, useEffect, useRef } from 'react'

import type { CollapsibleBlockProps } from '../collapsible-block'
import { CollapsibleBlock } from '../collapsible-block'
import { useMessageList } from '../message-list/message-list-context'
import { ToolIcon } from './tool-icon'

export type ToolShellProps = Omit<
  CollapsibleBlockProps,
  'children' | 'className' | 'label' | 'part'
> & {
  part: ToolUIPart
  messageId: string
  /** A callback places the failure indicator inside a custom label. */
  label: React.ReactNode | ((failed: boolean) => React.ReactNode)
  forceError?: boolean
  autoExpand?: boolean
  noErrorText?: boolean
  dense?: boolean
  className?: string
  children?: React.ReactNode
}

export function ToolShell({
  part,
  messageId,
  forceError,
  label,
  leadingIcon = <ToolIcon name={part.type.slice(5)} />,
  actions,
  footer,
  collapsible = true,
  autoExpand = false,
  fullWidth = false,
  surface = false,
  noErrorText = false,
  dense = true,
  className,
  children,
  ...props
}: ToolShellProps) {
  const { status, errorText, isAwaitingApproval } = useToolPart(
    part,
    messageId,
    forceError,
  )
  const [userOpen, setUserOpen] = useToolExpansion(
    toolBlockKey(messageId, part.toolCallId),
  )

  const note = (part as { approval?: { note?: string } }).approval?.note?.trim()
  const showErrorText = Boolean(errorText) && !noErrorText
  const hasContent = Children.toArray(children).length > 0
  const hasBody = hasContent || showErrorText || Boolean(note)
  const failed = hasToolFailed(part, forceError)
  const open = failed
    ? userOpen === true
    : isAwaitingApproval || (userOpen ?? autoExpand)

  return (
    <CollapsibleBlock
      data-slot="tool-block"
      data-tool-call-id={part.toolCallId}
      collapsible={collapsible}
      shimmer={status === 'running'}
      open={hasBody && open}
      onOpenChange={setUserOpen}
      canExpand={hasBody}
      fullWidth={fullWidth}
      surface={surface}
      dense={dense}
      className={className}
      leadingIcon={leadingIcon}
      label={
        typeof label === 'function' ? (
          label(failed)
        ) : failed ? (
          <span className="flex flex-wrap items-baseline gap-x-1">
            <span className="min-w-0">{label}</span>
            <span className="min-w-0">•</span>
            <span className="text-destructive">failed</span>
          </span>
        ) : (
          label
        )
      }
      actions={actions}
      footer={footer}
      {...props}
    >
      {hasBody && (
        <div className="space-y-2">
          {children}
          {showErrorText && (
            <pre className="bg-background text-destructive overflow-x-auto rounded px-2 py-1 text-xs">
              {errorText}
            </pre>
          )}
          {note && (
            <div className="text-muted-foreground text-xs">
              <span className="font-medium">You:</span> {note}
            </div>
          )}
        </div>
      )}
    </CollapsibleBlock>
  )
}

export type ToolStatus = 'pending' | 'running' | 'complete' | 'error'

export type ToolPartState = {
  status: ToolStatus
  errorText: string | undefined
  isAwaitingApproval: boolean
}

export function useToolPart(
  part: ToolUIPart,
  messageId: string,
  forceError?: boolean,
): ToolPartState {
  const awaitingApproval = useStreamAwaitingApproval()
  const processingMessageId = useStreamProcessingMessageId()
  const streamStore = useStreamStore()
  const sourceMessageId =
    (part as SourceMessagePart).sourceMessageId ?? messageId
  const messageList = useMessageList()

  const isAwaitingApproval =
    part.state === 'approval-requested' &&
    awaitingApproval &&
    processingMessageId === sourceMessageId

  const wasAwaitingApprovalRef = useRef(isAwaitingApproval)
  // Resume following once the approval resolves, but only when the turn
  // continues (approve/deny)
  useEffect(() => {
    if (wasAwaitingApprovalRef.current && !isAwaitingApproval) {
      const status = streamStore.getRawStatus()
      const turnContinues =
        status === 'pending' || status === 'streaming' || status === 'retrying'
      if (turnContinues) messageList?.resumeFollow()
    }
    wasAwaitingApprovalRef.current = isAwaitingApproval
  }, [isAwaitingApproval, messageList, streamStore])

  return {
    status: forceError ? 'error' : getToolStatus(part),
    errorText: getToolErrorText(part),
    isAwaitingApproval,
  }
}
