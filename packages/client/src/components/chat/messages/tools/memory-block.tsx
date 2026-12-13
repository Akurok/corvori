import { TrashIcon } from '@/components/ui/icons'
import { useToolExpansion } from '@/hooks/chat/tool-expansion'
import { useToolOutput } from '@/hooks/chat/tool-output'
import { getToolStatus, isToolInFlight } from '@/lib/chat/parts'
import { toolBlockKey } from '@/lib/chat/tool-expansion'
import { parseOutputValue } from '@/lib/chat/tool-output'
import { diffTextParts, intralineRanges, type TextRange } from '@/lib/shiki/intraline'
import { cn } from '@/lib/utils'
import type { MemoryChange, MemoryExcerpt } from '@cv/convex/validators/memories'

import { MemoryExcerptList } from '../memory-recall'
import { StoredSearchStatus } from './load-full-output'
import type { ToolRendererProps } from './tool-part-block'
import { ToolShell } from './tool-shell'

// dprint-ignore
const labels = {
  add: { idle: 'Add memory', running: 'Adding memory…', done: 'Added memory' },
  edit: { idle: 'Update memory', running: 'Updating memory…', done: 'Updated memory' },
  delete: { idle: 'Delete memory', running: 'Deleting memory…', done: 'Deleted memory' },
  search: { idle: 'Search memories', running: 'Searching memories…', done: 'Searched memories' },
}

function activity({ part, forceError }: ToolRendererProps, kind: keyof typeof labels) {
  const running = !forceError && isToolInFlight(part)
  const done = !forceError && getToolStatus(part) === 'complete'
  const action = labels[kind]
  const label = done ? action.done : running ? action.running : action.idle
  const denied = part.state === 'output-denied'
  return { done, running, label: denied ? `${label} · denied` : label }
}

export function UpdateMemoryBlock(props: ToolRendererProps) {
  const { part, messageId, forceError } = props
  const change = parseOutputValue<{ change: MemoryChange }>(part.input)?.change
  const kind = change?.kind === 'add' || change?.kind === 'delete' ? change.kind : 'edit'
  const { label, running, done } = activity(props, kind)
  const previous = 'previousMemoryText' in part ? part.previousMemoryText : undefined
  const before = done && typeof previous === 'string' ? previous : undefined
  const text = change?.kind !== 'delete' && typeof change?.text === 'string'
    ? change.text.trim()
    : undefined
  const icon = kind === 'delete'
    ? <TrashIcon aria-hidden className='text-muted-foreground size-3.5 shrink-0' />
    : undefined

  return (
    <ToolShell
      part={part}
      messageId={messageId}
      forceError={forceError}
      leadingIcon={icon}
      label={label}
      shimmer={running}
    >
      {(text || before) && <MemoryContent text={text} before={before} />}
    </ToolShell>
  )
}

type MemoryContentProps = { text?: string; before?: string }

function MemoryContent({ text, before }: MemoryContentProps) {
  if (before && text && before !== text) {
    const [removed, added] = intralineRanges([before, text], ['remove', 'add'])
    return (
      <div className='memory-diff max-h-80 overflow-y-auto rounded-lg text-sm'>
        <MemoryDiffRow text={before} changes={removed} removed />
        <MemoryDiffRow text={text} changes={added} />
      </div>
    )
  }
  return (
    <p
      dir='auto'
      className='max-h-60 overflow-y-auto text-sm wrap-anywhere whitespace-pre-wrap select-text'
    >
      {text ?? <del className='text-muted-foreground'>{before}</del>}
    </p>
  )
}

type DiffRowProps = { text: string; changes: TextRange[]; removed?: boolean }

function MemoryDiffRow({ text, changes, removed }: DiffRowProps) {
  const Mark = removed ? 'del' : 'ins'
  return (
    <div className={cn('flex gap-2 px-3 py-2', removed ? 'diff-remove' : 'diff-add')}>
      <span aria-hidden className='font-mono select-none'>{removed ? '−' : '+'}</span>
      <span className='sr-only'>{removed ? 'Before' : 'After'}</span>
      <p
        dir='auto'
        className='min-w-0 flex-1 wrap-anywhere whitespace-pre-wrap select-text'
      >
        {diffTextParts(text, changes).map((part, index) =>
          part.changed
            ? <Mark key={index} className='diff-change no-underline'>{part.text}</Mark>
            : part.text
        )}
      </p>
    </div>
  )
}

export function SearchMemoriesBlock(props: ToolRendererProps) {
  const { part, messageId, forceError } = props
  const { done, running, label } = activity(props, 'search')
  const [open] = useToolExpansion(toolBlockKey(messageId, part.toolCallId))
  const output = useToolOutput(part, messageId, { autoLoad: done && open === true })
  const { count, records } = memoryResults(output.output)
  const query = parseOutputValue<{ query: string }>(part.input)?.query
  const summary = done && count !== undefined ? `${label} · ${resultCount(count)}` : label

  return (
    <ToolShell
      part={part}
      messageId={messageId}
      forceError={forceError}
      label={summary}
      shimmer={running}
    >
      {typeof query === 'string' && (
        <div className='space-y-1'>
          <div className='text-muted-foreground text-xs font-medium'>Query</div>
          <p
            dir='auto'
            className='max-h-40 overflow-y-auto text-sm wrap-anywhere whitespace-pre-wrap select-text'
          >
            {query}
          </p>
        </div>
      )}
      {done && <MemoryResults records={records} output={output} />}
    </ToolShell>
  )
}

function resultCount(count: number) {
  if (count === 0) return 'No results'
  return count === 1 ? '1 result' : `${count} results`
}

function memoryResults(output: unknown) {
  const value = parseOutputValue<MemoryExcerpt[] | { count: number }>(output)
  if (!Array.isArray(value)) {
    return typeof value?.count === 'number' ? { count: value.count } : {}
  }
  if (!value.every(record => typeof record?.text === 'string')) return {}
  return { records: value, count: value.length }
}

type MemoryResultsProps = {
  records?: MemoryExcerpt[]
  output: ReturnType<typeof useToolOutput>
}

function MemoryResults({ records, output }: MemoryResultsProps) {
  if (output.truncated) return <StoredSearchStatus {...output} />
  if (!records) {
    return <p className='text-muted-foreground text-xs'>Search results unavailable.</p>
  }
  if (!records.length) return null
  return (
    <div className='max-h-80 overflow-y-auto border-t'>
      <MemoryExcerptList records={records} />
    </div>
  )
}
