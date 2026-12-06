import { createOptionalContext } from '@/hooks'
import { isToolInFlight, type ShellToolOutput } from '@/lib/chat'
import { isShellReportPart, type ShellReportPart } from '@/lib/chat/parts'
import { parseToolOutput } from '@/lib/chat/tool-output'
import * as ToolNames from '@cv/core/tool-names'
import type { ToolUIPart } from 'ai'
import { memo, useCallback, useMemo, useRef, useState } from 'react'

import { CollapsibleBlock } from '../collapsible-block'
import { ShellReportBlock } from '../shell-report-block'
import { ShellBlock } from './shell-block'
import { ToolIcon } from './tool-icon'
import { ToolList, ToolListItem } from './tool-list'
import { TOOL_LIST_WINDOW_THRESHOLD, WindowedToolList } from './windowed-tool-list'

export type ShellGroupState = {
  reportRunning: (id: string, running: boolean) => void
}

const [ShellGroupContext, useShellGroup] = createOptionalContext<
  ShellGroupState
>()

export { useShellGroup }

const COMMAND_LIST_CLASS = '[--tool-list-gap:--spacing(3)]'
const ESTIMATED_COMMAND_HEIGHT = 36

type ShellGroupBlockProps = {
  parts: Array<ToolUIPart | ShellReportPart>
  messageId: string
  toolErrors?: string[]
  alwaysExpand?: boolean
}

/** Groups shell commands and background completion reports. */
export const ShellGroupBlock = memo(function ShellGroupBlock({
  parts,
  ...commands
}: ShellGroupBlockProps) {
  const [state, hasRunning] = useRunningCommands()

  const inFlight = hasRunning
    || parts.some((part) => !isShellReportPart(part) && isToolInFlight(part))

  return (
    <ShellGroupContext.Provider value={state}>
      <CollapsibleBlock
        data-slot='shell-group'
        className='overflow-visible'
        collapsible={false}
        dense
        fullWidth
        leadingIcon={<ToolIcon name={ToolNames.SHELL_TOOL_NAME} />}
        label={
          <>
            {inFlight ? 'Running' : 'Ran'}{' '}
            <span className='text-foreground font-medium'>
              {parts.length} command
              {parts.length === 1 ? '' : 's'}
            </span>
          </>
        }
      >
        <ShellGroupCommands parts={parts} {...commands} />
      </CollapsibleBlock>
    </ShellGroupContext.Provider>
  )
})

const ShellGroupCommands = memo(function ShellGroupCommands({
  parts,
  messageId,
  toolErrors,
  alwaysExpand,
}: ShellGroupBlockProps) {
  const errors = new Set(toolErrors)
  const canWindow = !alwaysExpand && parts.length > TOOL_LIST_WINDOW_THRESHOLD
    && parts.every(isSettledCommand)
  // Keep the command instances when an already mounted live group settles.
  const [windowOnMount] = useState(canWindow)
  const renderItem = (part: ToolUIPart | ShellReportPart) =>
    isShellReportPart(part)
      ? <ShellReportBlock messageId={messageId} part={part} />
      : (
        <ShellBlock
          part={part}
          messageId={messageId}
          forceError={errors.has(part.toolCallId)}
          dense
          alwaysExpand={alwaysExpand}
        />
      )

  if (windowOnMount && canWindow) {
    return (
      <WindowedToolList
        items={parts}
        messageId={messageId}
        itemHeight={ESTIMATED_COMMAND_HEIGHT}
        className={COMMAND_LIST_CLASS}
        renderItem={renderItem}
      />
    )
  }

  return (
    <ToolList className={COMMAND_LIST_CLASS}>
      {parts.map((part) => (
        <ToolListItem
          key={isShellReportPart(part) ? part.jobId : part.toolCallId}
        >
          {renderItem(part)}
        </ToolListItem>
      ))}
    </ToolList>
  )
})

function isSettledCommand(
  part: ToolUIPart | ShellReportPart,
): part is ToolUIPart {
  if (part.type !== ToolNames.SHELL_TOOL_PART_TYPE) return false
  if (part.state !== 'output-available') return false
  const output = parseToolOutput<ShellToolOutput>(part)
  return output?.status !== 'running' && output?.status !== 'background'
}

/** Updates the group header only when the running set becomes empty or nonempty. */
function useRunningCommands() {
  const running = useRef(new Set<string>())
  const [hasRunning, setHasRunning] = useState(false)
  const reportRunning = useCallback((id: string, isRunning: boolean) => {
    const jobs = running.current
    const wasRunning = jobs.size > 0
    if (isRunning) jobs.add(id)
    else jobs.delete(id)
    const hasRunning = jobs.size > 0
    if (wasRunning !== hasRunning) setHasRunning(hasRunning)
  }, [])
  const state = useMemo(() => ({ reportRunning }), [reportRunning])
  return [state, hasRunning] as const
}
