import { useToolOutput } from '@/hooks/chat/tool-output'
import { parseOutputValue } from '@/lib/chat/tool-output'
import { toolDisplayName } from '@cv/core/approval-presentation'
import { MCP_PROTOCOL_TOOL_NAME } from '@cv/core/tool-names'
import type { McpProgress as Progress } from '@cv/core/types/mcp-operation'
import { isMcpResult, isMcpResultPreview } from '@cv/core/types/mcp-result'
import type { ToolUIPart } from 'ai'
import { memo } from 'react'

import { LoadFullOutput } from './tools/load-full-output'
import { McpProgress } from './tools/mcp-progress'
import { McpResultContent } from './tools/mcp-result-content'
import { RawToolValue, ResultDisclosure, ToolResultValue } from './tools/tool-result-value'
import { ToolShell } from './tools/tool-shell'

/** Generic fallback renderer for tools without a dedicated component. */
export const ToolBlock = memo(
  ({
    part,
    messageId,
    forceError,
  }: {
    part: ToolUIPart
    messageId: string
    forceError?: boolean
  }) => {
    const toolName = part.type.replace('tool-', '')

    const { output, truncated, loadFull, loadingFull, loadError } = useToolOutput(part,
      messageId)
    const progress = (part as { mcpProgress?: Progress }).mcpProgress
    const mcp = isMcpResult(output) ? output : undefined
    const preview = isMcpResultPreview(output) ? output : undefined
    const outputAvailable = part.state === 'output-available'
    const hasOutput = outputAvailable && output !== undefined && !preview
    const canLoad = truncated && (outputAvailable || Boolean(preview))
    const protocolMethod = toolName === MCP_PROTOCOL_TOOL_NAME
      ? parseOutputValue<{ method?: string }>(part.input)?.method
      : undefined

    const hasInput = Boolean(
      part.input && Object.keys(part.input as object).length > 0,
    )

    return (
      <ToolShell
        part={part}
        messageId={messageId}
        forceError={forceError || mcp?.result.isError || preview?.isError}
        label={
          <span className='text-foreground font-medium'>
            {toolDisplayName(toolName, part.input, part.title)}
          </span>
        }
      >
        {progress && <McpProgress progress={progress} />}
        {mcp
          ? <McpResultContent output={mcp} protocolMethod={protocolMethod} />
          : hasOutput && <ToolResultValue value={output} />}
        {loadError && (
          <p className='text-destructive text-xs' role='alert'>{loadError}</p>
        )}
        {canLoad && <LoadFullOutput onLoad={loadFull} loading={loadingFull} />}
        {hasInput && (
          <ResultDisclosure label='Input'>
            <RawToolValue value={part.input} />
          </ResultDisclosure>
        )}
      </ToolShell>
    )
  },
)
