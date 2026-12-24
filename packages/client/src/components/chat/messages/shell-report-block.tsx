import { useActiveSessionId } from '@/hooks/chat/session'
import { useToolExpansion } from '@/hooks/chat/tool-expansion'
import type { ShellReportPart } from '@/lib/chat/parts'
import { reportBlockKey } from '@/lib/chat/tool-expansion'
import { api } from '@cv/convex/_generated/api'
import type { Id } from '@cv/convex/_generated/dataModel'
import * as ToolNames from '@cv/core/tool-names'
import { useQuery } from 'convex/react'
import { memo } from 'react'

import { CollapsibleBlock } from './collapsible-block'
import { useMessageSeek } from './message-seek-context'
import { DeferredShellOutput } from './tools/deferred-shell-output'
import { ShellTerminalPlaceholder, ShellTextOutput } from './tools/shell-terminal'
import { ToolIcon } from './tools/tool-icon'

const STATUS_LABELS: Record<ShellReportPart['status'], string> = {
  done: 'finished',
  killed: 'was killed',
  timeout: 'timed out',
  lost: 'could no longer be tracked',
  failed: 'could not be checked',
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
  const sessionId = useActiveSessionId() as Id<'sessions'> | null
  const reference = useQuery(
    api.shellJobs.reference,
    sessionId ? { sessionId, jobId: part.jobId } : 'skip',
  )
  const seek = useMessageSeek()
  const terminal = reference?.terminal
  const hasCompleteOutput = terminal?.status === part.status
    && terminal.termOffset === 0
  const hasDiagnostics = terminal?.sandboxDenials?.length
    || terminal?.failedSandboxStages?.length
  const openOriginal = seek && reference && hasCompleteOutput && !hasDiagnostics
    ? () => seek(reference)
    : undefined
  const jobNumber = part.jobNumber ?? reference?.number
  const hasText = Boolean(part.text?.trim())

  return (
    <CollapsibleBlock
      data-slot='shell-report-block'
      className='overflow-visible'
      open={!openOriginal && (open ?? false)}
      onOpenChange={onOpenChange}
      onLabelClick={openOriginal}
      canExpand={!openOriginal && hasText}
      title={openOriginal ? 'Open original shell command' : undefined}
      surface='inset'
      dense
      leadingIcon={<ToolIcon name={ToolNames.SHELL_TOOL_NAME} />}
      label={reportLabel(part, jobNumber)}
    >
      {!openOriginal && hasText && (
        <DeferredShellOutput fallback={<ShellTerminalPlaceholder />}>
          <ShellTextOutput text={part.text} />
        </DeferredShellOutput>
      )}
    </CollapsibleBlock>
  )
})

function reportLabel(part: ShellReportPart, jobNumber: number | undefined) {
  const job = jobNumber === undefined ? 'Shell job' : `Shell job #${jobNumber}`
  const failed = part.status === 'done' && part.exitCode != null
    && part.exitCode !== 0
  const outcome = failed
    ? `exited with code ${part.exitCode}`
    : STATUS_LABELS[part.status]
  return `${job} ${outcome}`
}
