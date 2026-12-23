import { useToolOutput } from '@/hooks/chat/tool-output'
import { parseOutputValue } from '@/lib/chat/tool-output'
import { toolDisplayName } from '@cv/core/approval-presentation'
import { MCP_PROTOCOL_TOOL_NAME } from '@cv/core/tool-names'
import type { McpProgress as Progress } from '@cv/core/types/mcp-operation'
import { isMcpResult, isMcpResultPreview } from '@cv/core/types/mcp-result-decode'
import type { ToolUIPart } from 'ai'
import { memo, type ReactNode, useState } from 'react'

import { ErrorBlock } from './error-block'
import { McpProgress } from './tools/mcp-progress'
import { hasMcpJsonContent, MCP_TOOL_ERROR_MESSAGE, McpResultContent } from './tools/mcp-result-content'
import { hasJsonResult, ResultDisclosure, type ResultViewMode, ResultViewSwitch, ToolResultValue } from './tools/tool-result-value'
import { ToolShell } from './tools/tool-shell'

/** Generic fallback renderer for tools without a dedicated component. */
export const ToolBlock = memo(
  ({
    part,
    messageId,
    forceError,
    label,
  }: {
    part: ToolUIPart
    messageId: string
    forceError?: boolean
    label?: string
  }) => {
    const toolName = part.type.replace('tool-', '')
    const [viewMode, setViewMode] = useState<ResultViewMode>('tree')
    const [inputOpen, setInputOpen] = useState(false)
    const [storedOpen, setStoredOpen] = useState(false)

    const {
      output,
      hasStoredOutput,
      truncated,
      loadFull,
      loadingFull,
      loadError,
    } = useToolOutput(part, messageId)
    const progress = (part as { mcpProgress?: Progress }).mcpProgress
    const mcp = isMcpResult(output) ? output : undefined
    const preview = isMcpResultPreview(output) ? output : undefined
    const outputAvailable = part.state === 'output-available'
    const hasOutput = outputAvailable && output !== undefined && !preview
    const deferredOutput = hasStoredOutput && (outputAvailable || Boolean(preview))
    const protocolMethod = toolName === MCP_PROTOCOL_TOOL_NAME
      ? parseOutputValue<{ method?: string }>(part.input)?.method
      : undefined

    const hasInput = Boolean(
      part.input && Object.keys(part.input as object).length > 0,
    )
    const mcpError = mcp?.result.isError || preview?.isError
      ? MCP_TOOL_ERROR_MESSAGE
      : undefined
    const shellError = (!deferredOutput ? loadError : undefined) ?? mcpError
    const hasDetails = Boolean(progress)
      || deferredOutput
      || Boolean(mcp)
      || hasOutput
      || hasInput

    const outputVisible = !truncated && (!deferredOutput || storedOpen)
    const renderHeaderActions = (open: boolean) => {
      if (!open) return null
      const canSwitchOutput = outputVisible
        && (mcp
          ? hasMcpJsonContent(mcp, protocolMethod)
          : hasOutput && hasJsonResult(output))
      const canSwitchInput = hasInput && inputOpen && hasJsonResult(part.input)
      if (!canSwitchOutput && !canSwitchInput) return null
      return (
        <ResultViewSwitch
          value={viewMode}
          onChange={setViewMode}
          className='ml-1.5'
        />
      )
    }

    const renderedOutput = mcp
      ? (
        <McpResultContent
          output={mcp}
          protocolMethod={protocolMethod}
          showError={false}
          viewMode={viewMode}
        />
      )
      : hasOutput && <ToolResultValue value={output} mode={viewMode} />

    return (
      <ToolShell
        part={part}
        messageId={messageId}
        forceError={forceError || Boolean(mcpError)}
        errorMessage={shellError}
        actions={renderHeaderActions}
        label={
          <span className='font-medium'>
            {label ?? toolDisplayName(toolName, part.input, part.title)}
          </span>
        }
      >
        {hasDetails && (
          <div className='flex flex-col gap-1 text-xs'>
            {progress && <McpProgress progress={progress} />}
            {hasInput && (
              <ResultDisclosure
                label='Input'
                open={inputOpen}
                onOpenChange={setInputOpen}
              >
                <ToolResultValue value={part.input} mode={viewMode} />
              </ResultDisclosure>
            )}
            {deferredOutput
              ? (
                <StoredOutputDisclosure
                  open={storedOpen}
                  onOpenChange={setStoredOpen}
                  loading={loadingFull}
                  truncated={truncated}
                  loadError={loadError}
                  onLoad={loadFull}
                >
                  {!truncated && renderedOutput}
                </StoredOutputDisclosure>
              )
              : renderedOutput}
          </div>
        )}
      </ToolShell>
    )
  },
)

/** Loads offloaded tool output on first expand and shimmers while fetching. */
function StoredOutputDisclosure({
  open,
  onOpenChange,
  loading,
  truncated,
  loadError,
  onLoad,
  children,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  loading: boolean
  truncated: boolean
  loadError?: string
  onLoad: () => void
  children?: ReactNode
}) {
  function handleOpenChange(next: boolean) {
    if (loading) return
    onOpenChange(next)
    if (next && truncated) onLoad()
  }

  return (
    <ResultDisclosure
      label={loading ? 'Loading…' : 'Output'}
      shimmer={loading}
      open={open && !loading}
      onOpenChange={handleOpenChange}
    >
      {loadError ? <ErrorBlock error={loadError} /> : children}
    </ResultDisclosure>
  )
}
