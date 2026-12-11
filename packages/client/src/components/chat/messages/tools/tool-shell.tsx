import { useStreamAwaitingApproval, useStreamProcessingMessageId, useStreamStore } from '@/hooks/chat'
import { useToolExpansion } from '@/hooks/chat/tool-expansion'
import type { SourceMessagePart } from '@/lib/chat/combine'
import { getToolErrorText, getToolStatus, hasToolFailed } from '@/lib/chat/parts'
import { toolBlockKey } from '@/lib/chat/tool-expansion'
import type { ToolUIPart } from 'ai'
import { Children, useEffect, useRef } from 'react'

import type { CollapsibleBlockProps } from '../collapsible-block'
import { CollapsibleBlock } from '../collapsible-block'
import { ErrorBlock } from '../error-block'
import { useMessageList } from '../message-list/message-list-context'
import { ToolIcon } from './tool-icon'

export type ToolShellProps =
  & Omit<CollapsibleBlockProps, 'actions' | 'children' | 'className' | 'label' | 'part'>
  & {
    part: ToolUIPart
    messageId: string
    /** A callback places the failure indicator inside a custom label. */
    label: React.ReactNode | ((failed: boolean) => React.ReactNode)
    /** Optional header actions; a callback receives whether the tool block is open. */
    actions?: React.ReactNode | ((open: boolean) => React.ReactNode)
    forceError?: boolean
    /** Fallback error message rendered in the error block when part.errorText is absent. */
    errorMessage?: string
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
  errorMessage,
  label,
  leadingIcon = <ToolIcon name={part.type.slice(5)} />,
  actions,
  footer,
  collapsible = true,
  autoExpand = false,
  surface = 'inset-row',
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
  const resolvedError = errorText ?? errorMessage
  const showErrorText = Boolean(resolvedError) && !noErrorText
  const hasContent = Children.toArray(children).length > 0
  const hasBody = hasContent || showErrorText || Boolean(note)
  const failed = hasToolFailed(part, forceError)
  const open = failed
    ? userOpen === true
    : isAwaitingApproval || (userOpen ?? autoExpand)
  const isOpen = hasBody && open
  const resolvedActions = typeof actions === 'function' ? actions(isOpen) : actions

  return (
    <CollapsibleBlock
      data-slot='tool-block'
      data-tool-call-id={part.toolCallId}
      collapsible={collapsible}
      shimmer={status === 'running'}
      open={isOpen}
      onOpenChange={setUserOpen}
      canExpand={hasBody}
      surface={surface}
      dense={dense}
      className={className}
      leadingIcon={leadingIcon}
      label={typeof label === 'function'
        ? (
          label(failed)
        )
        : failed
        ? (
          <span className='flex min-w-0 items-baseline gap-x-1'>
            <span className='min-w-0 truncate'>{label}</span>
            <span aria-hidden className='shrink-0'>
              •
            </span>
            <span className='text-destructive shrink-0'>failed</span>
          </span>
        )
        : label}
      actions={resolvedActions}
      footer={footer}
      {...props}
    >
      {hasBody && (
        <div className='space-y-2'>
          {children}
          {note && (
            <div className='text-muted-foreground text-xs'>
              <span className='font-medium'>You:</span> {note}
            </div>
          )}
          {showErrorText && resolvedError && (
            <ErrorBlock
              storageKey={`${messageId}:${part.toolCallId}:error`}
              error={resolvedError}
            />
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
  const sourceMessageId = (part as SourceMessagePart).sourceMessageId ?? messageId
  const messageList = useMessageList()

  const isAwaitingApproval = part.state === 'approval-requested'
    && awaitingApproval
    && processingMessageId === sourceMessageId

  const wasAwaitingApprovalRef = useRef(isAwaitingApproval)
  // Resume following once the approval resolves, but only when the turn
  // continues (approve/deny)
  useEffect(() => {
    if (wasAwaitingApprovalRef.current && !isAwaitingApproval) {
      const status = streamStore.getRawStatus()
      const turnContinues = status === 'pending' || status === 'streaming'
        || status === 'retrying'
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
