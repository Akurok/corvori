import { useToolExpansion } from '@/hooks/chat/tool-expansion'
import { useToolOutput } from '@/hooks/chat/tool-output'
import { getToolStatus } from '@/lib/chat/parts'
import { toolBlockKey } from '@/lib/chat/tool-expansion'
import { parseOutputValue, parseToolOutput } from '@/lib/chat/tool-output'
import { attachmentReference } from '@cv/core/attachments'
import { CircleHelpIcon } from '@/components/ui/icons'

import { ToolBlock } from '../tool-block'
import { FileToolLabel } from './file-tool-label'
import { LoadFullOutput } from './load-full-output'
import type { ToolRendererProps } from './tool-part-block'
import { ToolShell } from './tool-shell'

type CopyInput = { reference?: unknown; destination?: unknown }
type CopyOutput = { filename?: unknown; path?: unknown }

function nonblankText(value: unknown) {
  return typeof value === 'string' && value.trim() ? value : undefined
}

function completed({ part, forceError }: ToolRendererProps) {
  return !forceError && getToolStatus(part) === 'complete'
}

export function SendMessageBlock(props: ToolRendererProps) {
  const input = parseOutputValue<{ task?: unknown; message?: unknown }>(props.part.input)
  const task = nonblankText(input?.task)
  const message = nonblankText(input?.message)
  const action = completed(props) ? 'Sent message' : 'Send message'

  return (
    <ToolShell {...props} label={task ? `${action} to ${task}` : action}>
      {message && <div className="text-xs whitespace-pre-wrap">{message}</div>}
    </ToolShell>
  )
}

export function SleepBlock(props: ToolRendererProps) {
  const input = parseOutputValue<{ seconds?: unknown }>(props.part.input)
  const seconds = typeof input?.seconds === 'number' ? input.seconds : undefined
  const action = completed(props) ? 'Waited' : 'Waiting'

  return (
    <ToolShell
      {...props}
      label={seconds === undefined ? action : `${action} for ${seconds}s`}
    />
  )
}

type AttachInput = { path?: unknown; filename?: unknown }

export function AttachFileBlock(props: ToolRendererProps) {
  const input = parseOutputValue<AttachInput>(props.part.input)
  const output = parseToolOutput<Pick<AttachInput, 'filename'>>(props.part)
  const filename = nonblankText(output?.filename)
    ?? nonblankText(input?.filename)
    ?? nonblankText(input?.path)?.split('/').pop()
  const action = completed(props) ? 'Attached' : 'Attach'

  return (
    <ToolShell
      {...props}
      label={<FileToolLabel action={action} path={filename} />}
    />
  )
}

export function KillShellBlock(props: ToolRendererProps) {
  const input = parseOutputValue<{ jobId?: unknown }>(props.part.input)
  const number = nonblankText(input?.jobId)
  const action = completed(props) ? 'Killed shell' : 'Kill shell'

  return (
    <ToolShell
      {...props}
      label={number ? `${action} #${number}` : action}
    />
  )
}

export function ReadSkillBlock(props: ToolRendererProps) {
  const input = parseOutputValue<{ skill_id?: unknown }>(props.part.input)
  const name = nonblankText(input?.skill_id)?.split('@', 1)[0]
  const label = name ? `Read ${name}` : 'Read skill'
  const output = parseToolOutput<{ description?: unknown }>(props.part)
  const description = nonblankText(output?.description)
  if (!description && completed(props)) {
    return <ToolBlock {...props} label={label} />
  }

  return (
    <ToolShell {...props} label={label}>
      {description && (
        <p className='text-xs wrap-anywhere whitespace-pre-wrap select-text'>
          {description}
        </p>
      )}
    </ToolShell>
  )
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
            <span className='min-w-0 truncate font-medium'>
              {source}
            </span>
          </span>
        )
        : (
          <span className='font-medium'>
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
        <span className='font-medium'>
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
          <span className='min-w-0 truncate font-medium'>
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
