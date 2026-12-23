import type { UIMessage } from 'ai'
import { dequal } from 'dequal'

import { buildRows, type MessageRow, omitReplyRow, rowKeysEqual } from './rows'
import type { MessageRecord, PartMetadata, UIMetadata } from './types'
import { createWorkIdentity } from './work-layout'

export type PaginationStatus =
  | 'LoadingFirstPage'
  | 'CanLoadMore'
  | 'LoadingMore'
  | 'Exhausted'

export type PaginationMetadata = {
  status: PaginationStatus
  isLoadingFirstPage: boolean
}

export type MessageWindowMetadata = {
  /** Last completed explicit window request; live updates leave it unchanged. */
  pageRevision: number
  /** Changes on deliberate jumps so pending pagination can be cancelled. */
  navigationRevision: number
  isLoadingFirstPage: boolean
  unavailableSeek?: WindowAnchor & { missing: 'message' | 'segment' }
  canLoadOlder: boolean
  canLoadNewer: boolean
  isAtLiveTail: boolean
  isLoadingOlder: boolean
  isLoadingNewer: boolean
}

export type WindowAnchor = {
  _id: string
  /** Anchors message at this segment. */
  segmentIndex?: number
}

export type WindowControls = {
  /** Returns true if a page request started. */
  extendOlder: () => boolean
  /** Returns true if a page request started. */
  extendNewer: () => boolean
  returnToLatest: () => void
  returnToOldest: () => void
  anchorAround: (anchor: WindowAnchor) => void
}

const NOOP_CONTROLS: WindowControls = {
  extendOlder: () => false,
  extendNewer: () => false,
  returnToLatest: () => {},
  returnToOldest: () => {},
  anchorAround: () => {},
}

const INITIAL_WINDOW_META: MessageWindowMetadata = {
  pageRevision: 0,
  navigationRevision: 0,
  isLoadingFirstPage: true,
  canLoadOlder: false,
  canLoadNewer: false,
  isAtLiveTail: true,
  isLoadingOlder: false,
  isLoadingNewer: false,
}

export type MessageStoreInput = {
  results: UIMessage[]
  controls: WindowControls
  meta: MessageWindowMetadata
  messageMetaByMessage: Map<string, MessageRecord>
  partMetaByMessage: Map<string, PartMetadata>
  /** Whether consecutive messages by the same sender are collapsed into a single one. */
  groupBySender: boolean
}

export type MessageWarningEntry = {
  messageId: string
  index: number
  warning: string
}

export type MessageIssues = {
  tailError: { messageId: string; error: string } | null
  warnings: readonly MessageWarningEntry[]
}

const EMPTY_MESSAGE_ISSUES: MessageIssues = {
  tailError: null,
  warnings: [],
}

export type MessageStore = ReturnType<typeof createMessageStore>

export function createMessageStore() {
  let ids: string[] = []
  let messagesById = new Map<string, UIMessage>()
  let results: UIMessage[] = []
  let messageMetaByMessage = new Map<string, MessageRecord>()
  let partMetaByMessage = new Map<string, PartMetadata>()
  let rows: MessageRow[] = []
  let messageIssues: MessageIssues = EMPTY_MESSAGE_ISSUES
  let latestMetadata: UIMetadata | undefined
  let windowMeta: MessageWindowMetadata = INITIAL_WINDOW_META
  let controls: WindowControls = NOOP_CONTROLS
  let groupBySender = false
  const resolveWorkId = createWorkIdentity()

  const listeners = new Set<() => void>()
  const pendingQuoteRemovals = new Set<string>()

  const subscribe = (listener: () => void) => {
    listeners.add(listener)
    return () => listeners.delete(listener)
  }

  const recomputeDerived = (): boolean => {
    const nextIssues = computeMessageIssues(
      ids,
      messageMetaByMessage,
      messageIssues,
    )
    const nextMetadata = computeLatestMetadata(
      ids,
      messageMetaByMessage,
      latestMetadata,
    )
    const changed = nextIssues !== messageIssues || nextMetadata !== latestMetadata
    messageIssues = nextIssues
    latestMetadata = nextMetadata
    return changed
  }

  const rebuildRows = (): boolean => {
    let nextRows = buildRows(
      ids,
      (id) => messagesById.get(id) ?? null,
      (id) => messageMetaByMessage.get(id),
      (id) => partMetaByMessage.get(id),
      { groupBySender, resolveWorkId },
    )
    for (const id of pendingQuoteRemovals) {
      nextRows = omitReplyRow(nextRows, id)
    }
    if (rowKeysEqual(rows, nextRows)) return false
    rows = nextRows
    return true
  }

  /** Drops an optimistically deleted message. */
  const evict = (messageId: string) => {
    if (!messagesById.has(messageId)) return
    ids = ids.filter((id) => id !== messageId)
    messagesById = mapWithout(messagesById, messageId)
    results = results.filter((message) => message.id !== messageId)
    messageMetaByMessage = mapWithout(messageMetaByMessage, messageId)
    partMetaByMessage = mapWithout(partMetaByMessage, messageId)
    recomputeDerived()
    rebuildRows()
    listeners.forEach((listener) => listener())
  }

  /** Hides the quote while saving, even if its message leaves the live query. */
  const beginReplyQuoteRemoval = (messageId: string) => {
    pendingQuoteRemovals.add(messageId)
    if (rebuildRows()) listeners.forEach((listener) => listener())

    return (saved: boolean) => {
      pendingQuoteRemovals.delete(messageId)
      const record = messageMetaByMessage.get(messageId)
      const reconciled = saved && record && (record.replyTo || record.replyQuotes?.length)
      if (reconciled) {
        messageMetaByMessage = new Map(messageMetaByMessage)
        messageMetaByMessage.set(messageId, {
          ...record,
          replyTo: undefined,
          replyQuotes: undefined,
        })
      }
      if (rebuildRows() || reconciled) {
        listeners.forEach((listener) => listener())
      }
    }
  }

  const sync = (input: MessageStoreInput) => {
    const reconciled = reconcileMessages(ids, messagesById, input.results)
    if (reconciled.changed) {
      ids = reconciled.ids
      messagesById = reconciled.byId
      results = reconciled.results
    }

    const nextMessageMeta = stableMap(
      messageMetaByMessage,
      input.messageMetaByMessage,
    )
    const messageMetaChanged = nextMessageMeta !== messageMetaByMessage
    if (messageMetaChanged) messageMetaByMessage = nextMessageMeta

    const nextPartMeta = stableMap(partMetaByMessage, input.partMetaByMessage)
    const partMetaChanged = nextPartMeta !== partMetaByMessage
    if (partMetaChanged) partMetaByMessage = nextPartMeta

    const derivedChanged = recomputeDerived()

    groupBySender = input.groupBySender
    const rowsChanged = rebuildRows()

    const windowMetaChanged = windowMeta !== input.meta && !dequal(windowMeta, input.meta)
    if (windowMetaChanged) windowMeta = input.meta

    controls = input.controls

    if (
      reconciled.changed
      || messageMetaChanged
      || partMetaChanged
      || derivedChanged
      || rowsChanged
      || windowMetaChanged
    ) {
      listeners.forEach((listener) => listener())
    }
  }

  return {
    subscribe,
    sync,
    evict,
    beginReplyQuoteRemoval,
    getIds: () => ids,
    getRows: () => rows,
    getMessageIssues: (): MessageIssues => messageIssues,
    getLatestMetadata: (): UIMetadata | undefined => latestMetadata,
    getWindowMetadata: () => windowMeta,
    getControls: () => controls,
    getResults: () => results,
    getMessage: (id: string): UIMessage | null => messagesById.get(id) ?? null,
    getIsLast: (id: string): boolean => ids.length > 0 && ids[ids.length - 1] === id,
    getagentId: (id: string): string | undefined =>
      agentIdFromMetadata(messageMetaByMessage.get(id)),
    getMessageMetadata: (id: string): MessageRecord | undefined =>
      messageMetaByMessage.get(id),
    getMessageMetaMap: (): Map<string, MessageRecord> => messageMetaByMessage,
    getPartMetadata: (id: string): PartMetadata | undefined => partMetaByMessage.get(id),
  }
}

/** Reconciles incoming messages against cached references, preserving stability. */
function reconcileMessages(
  previousIds: string[],
  previousById: Map<string, UIMessage>,
  incoming: UIMessage[],
) {
  const nextById = new Map<string, UIMessage>()
  const nextIds: string[] = []
  const nextResults: UIMessage[] = []
  let messagesChanged = false
  let idsChanged = previousIds.length !== incoming.length

  for (let i = 0; i < incoming.length; i++) {
    const message = incoming[i]!
    const previous = previousById.get(message.id)
    const kept = previous && messagesEqual(previous, message) ? previous : message
    if (kept !== previous) messagesChanged = true
    if (!idsChanged && previousIds[i] !== message.id) idsChanged = true
    nextById.set(message.id, kept)
    nextIds.push(message.id)
    nextResults.push(kept)
  }

  const changed = messagesChanged || idsChanged
  return {
    changed,
    idsChanged,
    ids: idsChanged ? nextIds : previousIds,
    byId: nextById,
    results: nextResults,
  }
}

/** Extracts the active tail error and ordered warnings, reusing prior snapshot when equal. */
function computeMessageIssues(
  ids: string[],
  metaByMessage: Map<string, MessageRecord>,
  previous: MessageIssues,
): MessageIssues {
  const lastId = ids[ids.length - 1]
  const error = lastId
    ? metaByMessage.get(lastId)?.metadata?.error
    : undefined
  const tailError = error ? { messageId: lastId!, error } : null

  let warnings: MessageWarningEntry[] | null = null
  for (let index = ids.length - 1; index >= 0; index--) {
    const id = ids[index]!
    const entries = metaByMessage.get(id)?.metadata?.warnings
    if (!entries?.length) continue
    warnings ??= []
    for (let warningIndex = 0; warningIndex < entries.length; warningIndex++) {
      warnings.push({
        messageId: id,
        index: warningIndex,
        warning: entries[warningIndex]!,
      })
    }
  }

  if (!tailError && !warnings) return EMPTY_MESSAGE_ISSUES
  const next: MessageIssues = { tailError, warnings: warnings ?? [] }
  return messageIssuesEqual(previous, next) ? previous : next
}

function messageIssuesEqual(a: MessageIssues, b: MessageIssues): boolean {
  if (a === b) return true
  if (a.tailError?.messageId !== b.tailError?.messageId) return false
  if (a.tailError?.error !== b.tailError?.error) return false
  if (a.warnings.length !== b.warnings.length) return false
  for (let i = 0; i < a.warnings.length; i++) {
    const left = a.warnings[i]!
    const right = b.warnings[i]!
    if (
      left.messageId !== right.messageId
      || left.index !== right.index
      || left.warning !== right.warning
    ) {
      return false
    }
  }
  return true
}

/** Finds the latest message usage, preserving the prior wrapper reference when equal. */
function computeLatestMetadata(
  ids: string[],
  metaByMessage: Map<string, MessageRecord>,
  previous: UIMetadata | undefined,
): UIMetadata | undefined {
  let usage: UIMetadata['usage'] | undefined
  for (let index = ids.length - 1; index >= 0; index--) {
    const candidate = metaByMessage.get(ids[index]!)?.metadata?.usage
    if (candidate) {
      usage = candidate
      break
    }
  }
  if (!usage) return undefined
  if (
    previous
    && (previous.usage === usage || dequal(previous.usage, usage))
  ) {
    return previous
  }
  return { usage }
}

function agentIdFromMetadata(
  metadata: MessageRecord | undefined,
): string | undefined {
  return metadata?.sender.type === 'agent' ? metadata.sender.id : undefined
}

function mapWithout<K, V>(map: Map<K, V>, key: K): Map<K, V> {
  if (!map.has(key)) return map
  const next = new Map(map)
  next.delete(key)
  return next
}

/** Performs reference-first deep comparison so consumers don't re-render on unrelated changes. */
function stableMap<T>(
  previous: Map<string, T>,
  next: Map<string, T>,
): Map<string, T> {
  if (previous === next) return previous
  let result: Map<string, T> | null = previous.size !== next.size
    ? new Map()
    : null
  let index = 0

  for (const [id, value] of next) {
    const prior = previous.get(id)
    const equal = prior === value || (prior !== undefined && dequal(prior, value))
    if (!equal && !result) {
      result = new Map()
      let copyIndex = 0
      for (const [prevId] of next) {
        if (copyIndex++ === index) break
        result.set(prevId, previous.get(prevId)!)
      }
    }
    if (result) result.set(id, equal ? prior! : value)
    index++
  }

  return result ?? previous
}

function messagesEqual(a: UIMessage, b: UIMessage): boolean {
  if (a === b) return true
  if (a.id !== b.id || a.role !== b.role) return false
  if (messageStatus(a) !== messageStatus(b)) return false
  if (a.parts === b.parts) return true
  if (a.parts.length !== b.parts.length) return false
  // Check from the tail first since streaming deltas mutate the last part.
  for (let i = a.parts.length - 1; i >= 0; i--) {
    const prev = a.parts[i]
    const next = b.parts[i]
    if (prev === next) continue
    if (!dequal(prev, next)) return false
  }
  return true
}

function messageStatus(message: UIMessage): string | undefined {
  return (message as { status?: string }).status
}
