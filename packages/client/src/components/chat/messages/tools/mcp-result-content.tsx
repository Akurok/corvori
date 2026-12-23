import { RippleButton } from '@/components/ui'
import { isJsonContainer, parseResultJson, sameResultJson } from '@/lib/chat/result-json'
import { downloadJson } from '@/lib/utils'
import type { McpContent, McpResult } from '@cv/core/types/mcp-result'
import { mcpResultBlocks } from '@cv/core/types/mcp-result-decode'
import { useState } from 'react'

import { ErrorBlock } from '../error-block'
import { ResultDisclosure, ResultText, type ResultViewMode, ResultViewSwitch, ToolResultValue } from './tool-result-value'

export const MCP_TOOL_ERROR_MESSAGE = 'The MCP server reported a tool error.'

const IMAGE_MIME_TYPE = /^image\/(png|jpeg|gif|webp|avif)$/
const AUDIO_MIME_TYPE = /^audio\/[a-z0-9.+-]+$/i

const PROTOCOL_RESULT_FIELDS: Record<string, string> = {
  get_server_info: 'initialization',
  list_prompts: 'prompts',
  list_resources: 'resources',
  list_resource_templates: 'resourceTemplates',
}

function resolveStructuredValue(output: McpResult, protocolMethod?: string) {
  const result = output.result
  const field = protocolMethod && Object.hasOwn(PROTOCOL_RESULT_FIELDS, protocolMethod)
    ? PROTOCOL_RESULT_FIELDS[protocolMethod]
    : undefined
  const structured = result.structuredContent
  return { structured, value: structured ?? (field ? result[field] : undefined) }
}

/** Checks whether an MCP result has JSON content suitable for tree/raw toggling. */
export function hasMcpJsonContent(output: McpResult, protocolMethod?: string) {
  const { structured, value } = resolveStructuredValue(output, protocolMethod)
  if (isJsonContainer(value)) return true
  if (structured) return false
  return mcpResultBlocks(output.result).some(
    (part) =>
      part.type === 'text'
      && typeof part.text === 'string'
      && parseResultJson(part.text) !== undefined,
  )
}

type McpResultContentProps = {
  output: McpResult
  protocolMethod?: string
  showError?: boolean
  /** Controlled tree/raw view mode; renders an inline switch when omitted. */
  viewMode?: ResultViewMode
}

/** Renders server content literally; remote resource links never trigger requests. */
export function McpResultContent({
  output,
  protocolMethod,
  showError = true,
  viewMode,
}: McpResultContentProps) {
  const [localMode, setLocalMode] = useState<ResultViewMode>('tree')
  const mode = viewMode ?? localMode
  const result = output.result
  const { structured, value } = resolveStructuredValue(output, protocolMethod)
  const showInlineSwitch = viewMode === undefined
    && hasMcpJsonContent(output, protocolMethod)

  return (
    <div className='flex flex-col gap-1 text-xs' data-mcp-result>
      {showInlineSwitch && (
        <ResultViewSwitch
          value={localMode}
          onChange={setLocalMode}
          className='self-end'
        />
      )}
      {value !== undefined && <ToolResultValue value={value} mode={mode} />}
      {mcpResultBlocks(result).map((part, index) => (
        <Content key={index} part={part} structured={structured} mode={mode} />
      ))}
      {showError && result.isError && <ErrorBlock error={MCP_TOOL_ERROR_MESSAGE} />}
    </div>
  )
}

type ContentProps = {
  part: McpContent
  structured?: Record<string, unknown>
  mode: ResultViewMode
}

function Content({ part, structured, mode }: ContentProps) {
  if (part.type === 'text' && typeof part.text === 'string') {
    if (!structured) return <ToolResultValue value={part.text} mode={mode} />
    if (sameResultJson(parseResultJson(part.text), structured)) return null
    return <ResultText text={part.text} />
  }

  const media = typeof part.data === 'string' && typeof part.mimeType === 'string'

  const isImage = media
    && part.type === 'image'
    && IMAGE_MIME_TYPE.test(String(part.mimeType))

  if (isImage) {
    return (
      <img
        src={`data:${part.mimeType};base64,${part.data}`}
        alt='Image returned by MCP server'
        className='max-h-96 w-auto max-w-full self-start object-contain'
        loading='lazy'
      />
    )
  }

  const isAudio = media
    && part.type === 'audio'
    && AUDIO_MIME_TYPE.test(String(part.mimeType))

  if (isAudio) {
    return (
      <audio
        controls
        preload='none'
        src={`data:${part.mimeType};base64,${part.data}`}
        aria-label='Audio returned by MCP server'
      />
    )
  }

  if (part.type === 'resource_link') return <ResourceLink part={part} />

  if (part.type === 'resource') {
    const resource = part.resource as Record<string, unknown> | undefined
    return (
      <div>
        <p className='break-all'>
          {String(resource?.uri ?? 'Embedded resource')}
        </p>
        {typeof resource?.text === 'string' && <ResultText text={resource.text} />}
        {typeof resource?.blob === 'string' && (
          <a
            href={`data:application/octet-stream;base64,${resource.blob}`}
            download='mcp-resource.bin'
            className='underline'
          >
            Download embedded resource
          </a>
        )}
        <Download value={part} label='Download complete resource (JSON)' />
      </div>
    )
  }

  return (
    <div>
      <p>Unsupported content type: {part.type}. Preserved as an artifact.</p>
      <Download value={part} label='Download content block (JSON)' />
    </div>
  )
}

function ResourceLink({ part }: { part: McpContent }) {
  const uri = typeof part.uri === 'string' ? part.uri : ''
  const name = typeof part.name === 'string' ? part.name.trim() : ''
  const label = name || uri
  if (!label) return null

  if (!uri || label === uri) {
    return (
      <p className='text-muted-foreground px-2.5 py-1 wrap-anywhere select-text'>
        {label}
      </p>
    )
  }

  return (
    <ResultDisclosure label={label}>
      <p className='px-2.5 py-1 wrap-anywhere select-text'>{uri}</p>
    </ResultDisclosure>
  )
}

function Download({ value, label }: { value: unknown; label: string }) {
  return (
    <RippleButton
      type='button'
      size='sm'
      variant='stealth'
      className='text-primary h-auto justify-start self-start p-0 text-xs underline'
      onClick={() => downloadJson(value, 'mcp-result.json')}
    >
      {label}
    </RippleButton>
  )
}
