import { useToolExpansion } from '@/hooks/chat/tool-expansion'
import type { ShellReportPart } from '@/lib/chat/parts'
import { reportBlockKey } from '@/lib/chat/tool-expansion'
import { memo } from 'react'

import { CollapsibleBlock } from './collapsible-block'
import { DeferredShellOutput } from './tools/deferred-shell-output'
import { HighlightedCommand } from './tools/highlighted-command'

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

  return (
    <CollapsibleBlock
      data-slot="shell-report-block"
      className="overflow-visible"
      open={open ?? false}
      onOpenChange={onOpenChange}
      surface="inset"
      fullWidth
      dense
      label={
        <span className="chat-tool-list-label font-mono">
          <HighlightedCommand command={part.command} />
          <span className="text-muted-foreground ml-2 text-[10px] uppercase">
            {STATUS_LABELS[part.status]}
            {part.exitCode != null &&
              part.exitCode !== 0 &&
              ` · ${part.exitCode}`}
          </span>
        </span>
      }
    >
      <DeferredShellOutput>
        <pre className="bg-m3-surface-container-lowest max-h-72 overflow-auto rounded-(--work-surface-inner-radius) border p-2 font-mono text-xs whitespace-pre-wrap">
          {part.text}
        </pre>
      </DeferredShellOutput>
    </CollapsibleBlock>
  )
})
