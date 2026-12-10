import { getToolStatus, hasToolFailed } from '@/lib/chat/parts'
import { cn } from '@/lib/utils'
import * as ToolNames from '@cv/core/tool-names'
import type { ToolUIPart } from 'ai'

import { CollapsibleBlock } from '../collapsible-block'
import { ToolIcon } from './tool-icon'
import { ToolShell } from './tool-shell'
import { WindowedToolList } from './windowed-tool-list'

type ReadFileInput = {
  path?: string
  offset?: number
  limit?: number
}

/** Renders one or more consecutive read_file calls as a list. */
export function ReadFileBlock({
  parts,
  messageId,
  toolErrors,
}: {
  parts: ToolUIPart[]
  messageId: string
  toolErrors?: string[]
}) {
  const label = (
    <>
      Read{' '}
      <span className='text-foreground font-medium'>
        {parts.length} {parts.length === 1 ? 'file' : 'files'}
      </span>
    </>
  )

  return (
    <CollapsibleBlock
      data-slot='read-file-block'
      collapsible={false}
      dense
      leadingIcon={<ToolIcon name={ToolNames.READ_FILE_TOOL_NAME} />}
      label={label}
    >
      <WindowedToolList
        items={parts}
        messageId={messageId}
        itemHeight={20}
        isActionable={isActionableRead}
        renderItem={(part) => (
          <ReadFileRow
            part={part}
            messageId={messageId}
            forceError={toolErrors?.includes(part.toolCallId)}
          />
        )}
      />
    </CollapsibleBlock>
  )
}

function isActionableRead(part: ToolUIPart) {
  return part.state === 'approval-requested'
}

type ReadFileRowProps = {
  part: ToolUIPart
  messageId: string
  forceError?: boolean
}

function ReadFileRow({ part, messageId, forceError }: ReadFileRowProps) {
  const path = (part.input as ReadFileInput | undefined)?.path
  const failed = hasToolFailed(part, forceError)
  const running = !failed && getToolStatus(part) === 'running'

  const label = (
    <span
      className={cn(
        'chat-tool-list-label min-w-0 truncate font-mono',
        running ? 'text-shimmer' : 'text-foreground',
      )}
    >
      {path?.startsWith('agent://') && 'Personal folder · '}
      {path ?? '…'}
    </span>
  )

  if (!failed) {
    return <div className='flex items-baseline'>{label}</div>
  }

  return (
    <ToolShell
      part={part}
      messageId={messageId}
      forceError={forceError}
      surface='inset'
      leadingIcon={null}
      label={label}
    />
  )
}
