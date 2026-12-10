import { useToolExpansion } from '@/hooks/chat/tool-expansion'
import { useToolOutput } from '@/hooks/chat/tool-output'
import { toolBlockKey } from '@/lib/chat/tool-expansion'
import { parseOutputValue, parseToolOutput } from '@/lib/chat/tool-output'
import { attachmentReference } from '@cv/core/attachments'
import { CircleHelpIcon } from 'lucide-react'

import { LoadFullOutput } from './load-full-output'
import type { ToolRendererProps } from './tool-part-block'
import { ToolShell } from './tool-shell'

type CopyInput = { reference?: unknown; destination?: unknown }
type CopyOutput = { filename?: unknown; path?: unknown }

function nonblankText(value: unknown) {
  return typeof value === 'string' && value.trim() ? value : undefined
}

export function CopyAttachmentBlock(props: ToolRendererProps) {
  const { part } = props
  const input = parseOutputValue<CopyInput>(part.input)
  const output = parseToolOutput<CopyOutput>(part)
  const reference = nonblankText(input?.reference)
  const source = nonblankText(output?.filename)
    ?? (reference ? attachmentReference(reference)?.filename : undefined)
  const sourceDetail = source ?? reference
  const destination = nonblankText(output?.path)
    ?? nonblankText(input?.destination)
  const hasDetails = Boolean(sourceDetail || destination)

  return (
    <ToolShell
      {...props}
      label={source
        ? (
          <span className='flex min-w-0 items-baseline gap-x-1'>
            <span className='shrink-0'>Copied</span>
            <span className='text-foreground min-w-0 truncate font-medium'>
              {source}
            </span>
          </span>
        )
        : (
          <span className='text-foreground font-medium'>
            Copy attachment
          </span>
        )}
    >
      {hasDetails && (
        <div className='space-y-1 text-xs wrap-anywhere select-text'>
          {sourceDetail && (
            <div>
              <span className='text-muted-foreground'>Source: </span>
              <span className='text-foreground font-mono'>{sourceDetail}</span>
            </div>
          )}
          {destination && (
            <div>
              <span className='text-muted-foreground'>Destination: </span>
              <span className='text-foreground font-mono'>{destination}</span>
            </div>
          )}
        </div>
      )}
    </ToolShell>
  )
}

export function InfoToolBlock(props: ToolRendererProps) {
  const { part, messageId } = props
  const name = nonblankText(parseOutputValue<{ name?: unknown }>(part.input)?.name)
  const [open] = useToolExpansion(toolBlockKey(messageId, part.toolCallId))
  const complete = part.state === 'output-available'
  const { output, truncated, ...loader } = useToolOutput(part, messageId, {
    autoLoad: complete && open === true,
  })
  const description = complete && !truncated
    && nonblankText(parseOutputValue<{ description?: unknown }>(output)?.description)

  return (
    <ToolShell
      {...props}
      leadingIcon={
        <CircleHelpIcon className='text-muted-foreground size-3.5' aria-hidden />
      }
      label={
        <span className='text-foreground font-medium'>
          {name ? `Inspected ${name}` : 'Inspect tool'}
        </span>
      }
    >
      {description && (
        <p className='text-xs wrap-anywhere whitespace-pre-wrap'>{description}</p>
      )}
      {complete && truncated && <DescriptionLoading {...loader} />}
    </ToolShell>
  )
}

type DescriptionLoader = Pick<
  ReturnType<typeof useToolOutput>,
  'loadError' | 'loadFull' | 'loadingFull'
>

function DescriptionLoading({ loadError, loadFull, loadingFull }: DescriptionLoader) {
  if (loadError) {
    return (
      <div>
        <p role='alert' className='text-destructive text-xs'>{loadError}</p>
        <LoadFullOutput onLoad={loadFull} loading={loadingFull} />
      </div>
    )
  }
  if (loadingFull) return <p role='status' className='text-xs'>Loading…</p>
  return null
}

type SearchInput = { query?: unknown; server?: unknown; tool?: unknown }
type SearchOutput = { tools?: unknown; servers?: unknown; name?: unknown }

function searchResultCount(output: SearchOutput | undefined, tool?: string) {
  if (!output) return undefined
  if (tool && output.name === tool) return 1
  if (Array.isArray(output.tools)) return output.tools.length
  if (Array.isArray(output.servers)) return output.servers.length
}

export function SearchMcpToolsBlock(props: ToolRendererProps) {
  const { part, messageId } = props
  const input = parseOutputValue<SearchInput>(part.input)
  const tool = nonblankText(input?.tool)
  const query = tool ?? nonblankText(input?.query)?.trim()
    ?? nonblankText(input?.server) ?? 'all servers'
  const inline = searchResultCount(
    parseToolOutput<SearchOutput>(part),
    tool,
  )
  const needsCount = part.state === 'output-available' && inline === undefined
  const { output } = useToolOutput(part, messageId, { autoLoad: needsCount })
  const count = needsCount
    ? searchResultCount(parseOutputValue<SearchOutput>(output), tool)
    : inline

  return (
    <ToolShell
      {...props}
      label={
        <span className='flex min-w-0 items-baseline gap-x-2'>
          <span className='text-foreground min-w-0 truncate font-medium'>
            Searched tools: {query}
          </span>
          {count !== undefined && (
            <span className='text-muted-foreground shrink-0'>
              {count} {count === 1 ? 'result' : 'results'}
            </span>
          )}
        </span>
      }
    />
  )
}
