import { RippleButton } from '@/components/ui'
import { isJsonContainer, parseResultJson, sameResultJson } from '@/lib/chat/result-json'
import { downloadJson } from '@/lib/utils'
import type { McpContent, McpResult } from '@cv/core/types/mcp-result'
import { mcpResultBlocks } from '@cv/core/types/mcp-result'

import { RawJsonDisclosure, ResultDisclosure, ResultText, ToolResultValue } from './tool-result-value'

const IMAGE_MIME_TYPE = /^image\/(png|jpeg|gif|webp|avif)$/
const AUDIO_MIME_TYPE = /^audio\/[a-z0-9.+-]+$/i

const PROTOCOL_RESULT_FIELDS: Record<string, string> = {
  get_server_info: 'initialization',
  list_prompts: 'prompts',
  list_resources: 'resources',
  list_resource_templates: 'resourceTemplates',
}

type McpResultContentProps = {
  output: McpResult
  protocolMethod?: string
}

/** Renders server content literally; remote resource links never trigger requests. */
export function McpResultContent({ output, protocolMethod }: McpResultContentProps) {
  const result = output.result
  const field = protocolMethod && Object.hasOwn(PROTOCOL_RESULT_FIELDS, protocolMethod)
    ? PROTOCOL_RESULT_FIELDS[protocolMethod]
    : undefined
  const structured = result.structuredContent
  const value = structured ?? (field ? result[field] : undefined)
  const hasJson = isJsonContainer(value)

  return (
    <div className='flex flex-col gap-2 text-xs' data-mcp-result>
      {result.isError && (
        <p className='text-destructive' role='alert'>
          The MCP server reported a tool error.
        </p>
      )}
      {value !== undefined && <ToolResultValue value={value} showRawJson={!hasJson} />}
      {mcpResultBlocks(result).map((part, index) => (
        <Content key={index} part={part} structured={structured} />
      ))}
      {hasJson && <RawJsonDisclosure value={value} />}
    </div>
  )
}

type ContentProps = { part: McpContent; structured?: Record<string, unknown> }

function Content({ part, structured }: ContentProps) {
  if (part.type === 'text' && typeof part.text === 'string') {
    if (!structured) return <ToolResultValue value={part.text} />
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
    return <p className='text-muted-foreground wrap-anywhere'>{label}</p>
  }

  return (
    <ResultDisclosure label={label}>
      <p className='wrap-anywhere'>{uri}</p>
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
