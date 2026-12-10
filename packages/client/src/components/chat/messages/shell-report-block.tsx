import { useToolExpansion } from '@/hooks/chat/tool-expansion'
import type { ShellReportPart } from '@/lib/chat/parts'
import { reportBlockKey } from '@/lib/chat/tool-expansion'
import * as ToolNames from '@cv/core/tool-names'
import { memo } from 'react'

import { CollapsibleBlock } from './collapsible-block'
import { DeferredShellOutput } from './tools/deferred-shell-output'
import { HighlightedCommand } from './tools/highlighted-command'
import { ShellTerminalPlaceholder, ShellTextOutput } from './tools/shell-terminal'
import { ToolIcon } from './tools/tool-icon'

const STATUS_LABELS: Record<ShellReportPart['status'], string> = {
  done: 'done',
  killed: 'killed',
  timeout: 'timed out',
  lost: 'lost',
  failed: 'failed',
}

/** A background shell job's result, shown after its tool call settled. */
export const ShellReportBlock = memo(function ShellReportBlock({
  part,
  messageId,
}: {
  part: ShellReportPart
  messageId: string
}) {
  const [open, onOpenChange] = useToolExpansion(
    reportBlockKey(messageId, part.jobId),
  )

  const hasText = typeof part.text === 'string' && part.text.trim() !== ''

  return (
    <CollapsibleBlock
      data-slot='shell-report-block'
      className='overflow-visible'
      open={open ?? false}
      onOpenChange={onOpenChange}
      surface='inset-row'
      dense
      leadingIcon={<ToolIcon name={ToolNames.SHELL_TOOL_NAME} />}
      label={
        <span className='flex min-w-0 items-baseline'>
          <span className='min-w-0 truncate'>
            Ran{' '}
            <span className='font-mono'>
              <HighlightedCommand command={part.command} />
            </span>
          </span>
          <span className='text-muted-foreground ml-2 shrink-0 font-mono text-[10px] uppercase'>
            {STATUS_LABELS[part.status]}
            {part.exitCode != null
              && part.exitCode !== 0
              && ` · ${part.exitCode}`}
          </span>
        </span>
      }
    >
      {hasText
        ? (
          <DeferredShellOutput
            fallback={<ShellTerminalPlaceholder command={part.command} />}
          >
            <ShellTextOutput command={part.command} text={part.text} />
          </DeferredShellOutput>
        )
        : <ShellTextOutput command={part.command} text={part.text} />}
    </CollapsibleBlock>
  )
})
