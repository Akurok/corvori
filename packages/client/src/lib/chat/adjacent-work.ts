import type { MessageStore } from './message-store'
import { hasFooterContent, type MessageRow, segmentGroupsFor } from './rows'
import type { ResolveWorkId } from './work-layout'
import { summarizeWorkSources } from './work-summary'

type WorkRow = Extract<MessageRow, { kind: 'work' }>
type Source = Pick<WorkRow, 'messageId' | 'work'>

export type CombinedWork = {
  continuations: Source[]
  summary: ReturnType<typeof summarizeWorkSources>
}

/** Returns the trailing work in the message the agent is currently processing. */
export function activeWorkSource(row: WorkRow, processingId?: string) {
  if (!row.trailing || !processingId) return
  const tail = row.combined?.continuations.at(-1) ?? row
  if (tail.messageId === processingId) return tail
}

type Options = Pick<MessageStore, 'getMessage' | 'getPartMetadata'> & {
  getMetadata: MessageStore['getMessageMetadata']
  resolveWorkId?: ResolveWorkId
}

/** Finds the local addresses and tool IDs belonging to a message in this run. */
export function workForMessage(row: WorkRow, messageId: string) {
  if (row.messageId === messageId) return row.work
  return row.combined?.continuations.find(
    (source) => source.messageId === messageId,
  )?.work
}

function continuesWork(previous: WorkRow, next: WorkRow, options: Options) {
  const header = previous.senderGroupId ?? previous.messageId
  return (
    next.senderGroupId === header
    && previous.messageId !== next.messageId
    && !options.getMetadata(previous.messageId)?.hasNewerSegments
    && !options.getMetadata(next.messageId)?.hasOlderSegments
  )
}

function isEmptyFooter(row: MessageRow, options: Options) {
  if (row.kind !== 'footer') return false
  const meta = options.getMetadata(row.messageId)
  return !meta?.type && !hasFooterContent(meta, row.duration, row.actions)
}

/** Joins contiguous work after shell reports have found their original calls. */
export function foldAdjacentWork(
  rows: MessageRow[],
  options: Options,
): MessageRow[] {
  const result: MessageRow[] = []
  const claimed = new Set<string>()
  let sources: WorkRow[] = []
  let children: MessageRow[] = []
  const flush = () => {
    if (!sources.length) return
    appendRun(result, sources, children, options, claimed)
    sources = []
    children = []
  }

  for (const row of rows) {
    const last = sources.at(-1)
    if (row.kind === 'work') {
      if (last && !continuesWork(last, row, options)) flush()
      sources.push(row)
      continue
    }
    const workChild = row.kind === 'group' && row.workId === last?.work.id
    if (last && (workChild || isEmptyFooter(row, options))) {
      children.push(row)
      continue
    }
    flush()
    result.push(row)
  }
  flush()
  return result
}

function appendRun(
  result: MessageRow[],
  sources: WorkRow[],
  children: MessageRow[],
  options: Options,
  claimed: Set<string>,
) {
  const [first, ...rest] = sources
  const { work } = first
  const thoughtOnly = sources.every(
    ({ work: source }) => !source.toolCallIds.length && !source.reports?.length,
  )
  if (thoughtOnly) {
    let applyGrouped = Boolean(first.grouped)
    for (const child of children) {
      result.push(inlineThought(child, applyGrouped))
      if (child.kind === 'group') applyGrouped = false
    }
    return
  }

  const ids = sources.map(({ work }) => work.id)
  const id = options.resolveWorkId?.('transcript', ids, claimed, work.id)
    ?? work.id
  claimed.add(id)
  const partial = sources.some(({ work }) => work.partial)
  result.push({
    ...first,
    key: `w:${id}`,
    work: { ...work, id, partial },
    ...(rest.length > 0 && {
      trailing: sources.at(-1)?.trailing,
      combined: {
        continuations: rest.map(({ messageId, work }) => ({ messageId, work })),
        summary: combinedSummary(sources, options),
      },
    }),
  })
  for (const child of children) {
    result.push(child.kind === 'group' ? { ...child, workId: id } : child)
  }
}

function inlineThought(child: MessageRow, grouped?: boolean): MessageRow {
  if (child.kind !== 'group') return child
  const { workId: _, ...inline } = child
  return grouped ? { ...inline, grouped: true } : inline
}

function combinedSummary(sources: Source[], options: Options) {
  return summarizeWorkSources(
    sources.map(({ messageId, work }) => {
      const message = options.getMessage(messageId)!
      return {
        messageId,
        work,
        slices: segmentGroupsFor(message, options.getMetadata(messageId)),
        toolErrors: options.getPartMetadata(messageId)?.toolErrors,
      }
    }),
  )
}
