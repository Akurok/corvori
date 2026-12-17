import { MESSAGE_SPLIT_BUDGET_BYTES } from '@cv/core/const'
import { type MessagePlacement, messagePosition } from '@cv/core/message-position'
import { preservePlanPresentationParts } from '@cv/core/utils/presented-plan'
import { splitParts } from '@cv/core/utils/size'

import type { Doc, Id } from '../_generated/dataModel'
import type { MutationCtx, QueryCtx } from '../_generated/server'
import { error } from '../errors'
import type { TokenUsage } from '../validators/providers'
import { assertPartsCap, assertSegmentFits } from './caps'
import { insertQuoteLinks } from './chat/quoteLinks'
import { EMPTY_TRANSCRIPT_PARTS_SIZE, transcriptSegmentSize } from './chat/transcriptParts'
import { canGenerateLinkPreviews, deleteLinkPreviewImages, reconcileLinkPreviews } from './linkPreviews/records'
import { removeForMessage as removeMcpOperations } from './mcp/operations/records'
import { isContextEligible, replaceEvaluationPlaceholders, searchTextFromParts } from './messages'
import { removePresentationParts } from './planPresentationParts'
import { releaseEvaluation } from './promptEvaluation/records'
import { resolveAuthor } from './session/authorProfiles'
import { advanceCompletedHistoryRevision } from './session/state'
import { removeDeliveriesForMessage } from './shell/outputDeliveries'
import { removeShellReferences } from './shell/references'
import { clearStreamDeltas, hydrateSegmentDeltas } from './stream/deltas'
import { collectToolOutputStorageIds, retainedMemorySnapshots } from './stream/toolOutput'
import { removeExecResultsForMessage } from './workspaceExec/resultRecords'
import { preserveStoredExecResults } from './workspaceExec/resultRefs'

/** A message doc joined with its selected version's parts (concatenated segments). */
export type MessageWithParts = Doc<'messages'> & { parts: unknown[] }

type InsertMessageFields = {
  sessionId: Id<'sessions'>
  clientSendId?: Doc<'messages'>['clientSendId']
  sender: Doc<'messages'>['sender']
  senderName?: Doc<'messages'>['senderName']
  role: Doc<'messages'>['role']
  type?: Doc<'messages'>['type']
  status: Doc<'messages'>['status']
  metadata?: Doc<'messages'>['metadata']
  hidden?: boolean
  extra?: Doc<'messages'>['extra']
  replyTo?: Doc<'messages'>['replyTo']
  replyQuotes?: Doc<'messages'>['replyQuotes']
  summaryBoundaryCreationTime?: number
  /** Bulk copies keep saved text without looking up its links. */
  skipLinkPreviews?: boolean
}

/** Invalidates history if this document could be present in a completed snapshot. */
export async function invalidateCompletedHistory(
  ctx: MutationCtx,
  message: Pick<Doc<'messages'>, 'sessionId' | 'status' | 'contextEligible'>,
) {
  if (message.status === 'done' && message.contextEligible) {
    await advanceCompletedHistoryRevision(ctx, message.sessionId)
  }
}

/** Point read of a single segment row. */
export function getSegmentRow(
  ctx: QueryCtx,
  messageId: Id<'messages'>,
  version: number,
  segmentIndex: number,
) {
  return ctx.db
    .query('messageContents')
    .withIndex('by_messageId_version_segment', (q) =>
      q
        .eq('messageId', messageId)
        .eq('version', version)
        .eq('segmentIndex', segmentIndex))
    .unique()
}

/** All segment rows of one version, in ascending segment order. */
export function listSegments(
  ctx: QueryCtx,
  messageId: Id<'messages'>,
  version: number,
) {
  return queryMessageSegments(ctx, messageId, version).collect()
}

export function queryMessageSegments(
  ctx: QueryCtx,
  messageId: Id<'messages'>,
  version: number,
) {
  return ctx.db
    .query('messageContents')
    .withIndex('by_messageId_version_segment',
      (q) => q.eq('messageId', messageId).eq('version', version))
}

export async function listSelectedSegments(
  ctx: QueryCtx,
  message: Doc<'messages'>,
) {
  const segments = await listSegments(ctx, message._id, message.selectedVersion)
  if (message.status !== 'processing' || segments.length === 0) return segments
  const tail = segments[segments.length - 1]
  const hydrated = await hydrateSegmentDeltas(ctx, tail)
  if (!hydrated || hydrated === tail) return segments
  return [...segments.slice(0, -1), hydrated]
}

/** Stable rows before a processing message's mutable tail. */
export function listSegmentsBefore(
  ctx: QueryCtx,
  message: Doc<'messages'>,
  segmentIndex: number,
) {
  return ctx.db
    .query('messageContents')
    .withIndex('by_messageId_version_segment', (q) =>
      q
        .eq('messageId', message._id)
        .eq('version', message.selectedVersion)
        .lt('segmentIndex', segmentIndex))
    .collect()
}

/** The last segment row of the selected version (the one a stream writes to). */
export function getActiveSegmentRow(ctx: QueryCtx, message: Doc<'messages'>) {
  return ctx.db
    .query('messageContents')
    .withIndex('by_messageId_version_segment',
      (q) => q.eq('messageId', message._id).eq('version', message.selectedVersion))
    .order('desc')
    .first()
}

/** Every content row of a message across all versions (for cleanup). */
export function listAllRows(ctx: QueryCtx, messageId: Id<'messages'>) {
  return ctx.db
    .query('messageContents')
    .withIndex('by_messageId_version_segment', (q) => q.eq('messageId', messageId))
    .collect()
}

/** The first segment row of each version (for switcher previews). */
export async function listVersionHeads(
  ctx: QueryCtx,
  message: Doc<'messages'>,
) {
  const heads = await Promise.all(
    Array.from({ length: message.versionCount }, (_, index) =>
      ctx.db
        .query('messageContents')
        .withIndex('by_messageId_version_segment',
          (q) => q.eq('messageId', message._id).eq('version', index + 1))
        .first()),
  )
  return heads.filter((row) => row !== null)
}

/** The raw segment row a stream writes to without folding pending deltas. */
export async function getRawProcessingSegmentRow(
  ctx: QueryCtx,
  stream: Doc<'streams'>,
) {
  if (stream.state.processingContentId) {
    return ctx.db.get(stream.state.processingContentId)
  }
  if (!stream.state.processingMessageId) return null
  const message = await ctx.db.get(stream.state.processingMessageId)
  return message ? getActiveSegmentRow(ctx, message) : null
}

/** The segment row a stream is writing to, with pending deltas folded in. */
export async function getProcessingSegmentRow(
  ctx: QueryCtx,
  stream: Doc<'streams'>,
) {
  return hydrateSegmentDeltas(ctx, await getRawProcessingSegmentRow(ctx, stream))
}

export async function withParts(
  ctx: QueryCtx,
  message: Doc<'messages'>,
): Promise<MessageWithParts> {
  const segments = await listSelectedSegments(ctx, message)
  return { ...message, parts: segments.flatMap((segment) => segment.parts) }
}

export function withPartsMany(
  ctx: QueryCtx,
  messages: Doc<'messages'>[],
): Promise<MessageWithParts[]> {
  return Promise.all(messages.map((message) => withParts(ctx, message)))
}

/** Parts from every version of a message (for cleanup). */
export async function allVersionParts(
  ctx: QueryCtx,
  messageId: Id<'messages'>,
): Promise<unknown[]> {
  const rows = await listAllRows(ctx, messageId)
  return rows.flatMap((row) => row.parts)
}

/**
 * Inserts a message doc plus the content rows for version 1. Messages that grow
 * too large get split into segments.
 *
 * The returned `contentId` is the last segment, which is where streaming continues.
 */
export async function insertMessage(
  ctx: MutationCtx,
  { skipLinkPreviews, ...fields }: InsertMessageFields,
  parts: unknown[],
  placement?: MessagePlacement,
) {
  assertPartsCap(parts)
  const segments = splitParts(parts, MESSAGE_SPLIT_BUDGET_BYTES)
  const senderName = await readMessageSenderName(ctx, fields)

  // Convex assigns both inputs to the position key on insert, in this transaction.
  const messageId = await ctx.db.insert('messages', {
    ...fields,
    senderName,
    position: '',
    selectedVersion: 1,
    versionCount: 1,
    ...(fields.status === 'processing' && {
      activeSegmentIndex: segments.length - 1,
    }),
    contextEligible: isContextEligible(parts),
  })
  const message = await ctx.db.get(messageId)
  if (!message) error('Message missing after insertion', 500)
  if (message.replyQuotes) await insertQuoteLinks(ctx, message)

  await ctx.db.patch(messageId, {
    position: messagePosition(message, placement),
  })

  const generatePreviews = !skipLinkPreviews && canGenerateLinkPreviews(fields)

  let contentId = await insertSegment(
    ctx,
    messageId,
    fields,
    segments[0],
    0,
    generatePreviews,
  )
  for (const [index, segmentParts] of segments.slice(1).entries()) {
    contentId = await insertSegment(
      ctx,
      messageId,
      fields,
      segmentParts,
      index + 1,
      generatePreviews,
    )
  }

  await invalidateCompletedHistory(ctx, message)

  return { messageId, contentId, segments }
}

async function readMessageSenderName(
  ctx: QueryCtx,
  fields: InsertMessageFields,
) {
  const { sessionId, sender, senderName, role, type, hidden } = fields
  if (senderName !== undefined) return senderName
  if (role === 'system' && (type || hidden)) return null
  return (await resolveAuthor(ctx, sessionId, sender))?.name ?? null
}

async function insertSegment(
  ctx: MutationCtx,
  messageId: Id<'messages'>,
  fields: InsertMessageFields,
  parts: unknown[],
  segmentIndex: number,
  generatePreviews: boolean,
) {
  const contentId = await ctx.db.insert('messageContents', {
    messageId,
    sessionId: fields.sessionId,
    version: 1,
    segmentIndex,
    parts,
    ...(fields.status !== 'processing' && {
      transcriptSizeBytes: transcriptSegmentSize({ parts }),
    }),
    metadata: segmentIndex === 0 ? fields.metadata : undefined,
    // Hidden messages must not surface in message search
    searchText: fields.hidden ? undefined : searchTextFromParts(parts),
  })
  if (generatePreviews) {
    await reconcileLinkPreviews(ctx, { _id: contentId }, parts)
  }
  return contentId
}

type AddVersionArgs = {
  message: Doc<'messages'>
  parts?: unknown[]
}

/** Appends a fresh version and selects it (used by Retry). */
export async function addVersion(
  ctx: MutationCtx,
  { message, parts = [] }: AddVersionArgs,
) {
  assertSegmentFits(parts)
  const version = message.versionCount + 1

  const contentId = await ctx.db.insert('messageContents', {
    messageId: message._id,
    sessionId: message.sessionId,
    version,
    segmentIndex: 0,
    parts,
    transcriptSizeBytes: transcriptSegmentSize({ parts }),
    searchText: searchTextFromParts(parts),
  })

  const contextEligible = isContextEligible(parts)
  await ctx.db.patch(message._id, {
    selectedVersion: version,
    versionCount: version,
    contextEligible,
    metadata: undefined,
  })

  await invalidatePartsChange(ctx, message, contextEligible)

  return { contentId, version }
}

/** Appends an empty segment after the active one (used by the byte-cap split). */
export async function appendSegment(
  ctx: MutationCtx,
  activeRow: Doc<'messageContents'>,
) {
  const segmentIndex = activeRow.segmentIndex + 1
  const contentId = await ctx.db.insert('messageContents', {
    messageId: activeRow.messageId,
    sessionId: activeRow.sessionId,
    version: activeRow.version,
    segmentIndex,
    parts: [],
    transcriptSizeBytes: EMPTY_TRANSCRIPT_PARTS_SIZE,
  })
  await ctx.db.patch(activeRow.messageId, { activeSegmentIndex: segmentIndex })
  return contentId
}

/** Streams a segment row's parts, re-deriving the doc's eligibility cheaply. */
export async function patchSegmentParts(
  ctx: MutationCtx,
  messageId: Id<'messages'>,
  row: Doc<'messageContents'>,
  parts: unknown[],
) {
  parts = preserveStoredExecResults(row.parts, parts)
  parts = preservePlanPresentationParts(row.parts, parts)
  await Promise.all([
    ctx.db.patch(row._id, { parts, transcriptSizeBytes: undefined }),
    clearStreamDeltas(ctx, row._id),
  ])
  const contextEligible = row.segmentIndex > 0 || isContextEligible(parts)
  const message = await ctx.db.get(messageId)
  if (!message) return
  if (message.contextEligible !== contextEligible) {
    await ctx.db.patch(messageId, { contextEligible })
  }
  if (message.status !== 'done') return
  if (canGenerateLinkPreviews(message)) {
    await reconcileLinkPreviews(ctx, row, parts)
  }
  if (
    row.version === message.selectedVersion
    || message.contextEligible !== contextEligible
  ) {
    await invalidatePartsChange(ctx, message, contextEligible)
  }
}

async function invalidatePartsChange(
  ctx: MutationCtx,
  message: Doc<'messages'>,
  contextEligible: boolean,
) {
  await invalidateCompletedHistory(ctx, {
    ...message,
    contextEligible: message.contextEligible || contextEligible,
  })
}

/** Writes a processing segment's final parts, search text and metadata slice. */
export async function sealSegment(
  ctx: MutationCtx,
  row: Doc<'messageContents'>,
  parts: unknown[],
  metadata?: Doc<'messages'>['metadata'],
) {
  parts = preserveStoredExecResults(row.parts, parts)
  parts = preservePlanPresentationParts(row.parts, parts)
  const memorySnapshots = retainedMemorySnapshots(row.memorySnapshots, parts)
  await Promise.all([
    ctx.db.patch(row._id, {
      parts,
      transcriptSizeBytes: transcriptSegmentSize({ parts, memorySnapshots }),
      memorySnapshots,
      searchText: searchTextFromParts(parts),
      metadata,
    }),
    clearStreamDeltas(ctx, row._id),
  ])
}

type FinalizeTurnArgs = {
  message: Doc<'messages'>
  row: Doc<'messageContents'>
  parts: unknown[]
  metadata?: Doc<'messages'>['metadata']
}

/** Seals the active segment and finalizes the turn's message doc. */
export async function finalizeTurn(
  ctx: MutationCtx,
  { message, row, parts, metadata }: FinalizeTurnArgs,
) {
  await sealSegment(ctx, row, parts, metadata)

  const segments = await listSelectedSegments(ctx, message)
  const contextEligible = segments.some((segment) => segment.parts.length > 0)
  await ctx.db.patch(message._id, {
    status: 'done',
    contextEligible,
    metadata: mergeSegmentMetadata(segments),
  })
  await reconcileFinishedLinkPreviews(
    ctx,
    { ...message, status: 'done' },
    segments,
  )
  await invalidateCompletedHistory(ctx, {
    ...message,
    status: 'done',
    contextEligible,
  })
  return segments
}

export async function reconcileFinishedLinkPreviews(
  ctx: MutationCtx,
  message: Doc<'messages'>,
  segments?: Doc<'messageContents'>[],
) {
  if (!canGenerateLinkPreviews(message)) return
  for (
    const segment of segments
      ?? (await listSelectedSegments(ctx, message))
  ) {
    await reconcileLinkPreviews(ctx, segment, segment.parts)
  }
}

/** Writes provider metadata to a segment row and the doc's turn accumulation. */
export async function saveSegmentMeta(
  ctx: MutationCtx,
  {
    row,
    messageId,
    rowMetadata,
    docMetadata,
  }: {
    row: Doc<'messageContents'>
    messageId: Id<'messages'>
    rowMetadata: Doc<'messages'>['metadata']
    docMetadata: Doc<'messages'>['metadata']
  },
) {
  await ctx.db.patch(row._id, { metadata: rowMetadata })
  await ctx.db.patch(messageId, { metadata: docMetadata })
}

/** Collapses the selected version to a single segment-0 row (message edit). */
export async function replaceSelectedContent(
  ctx: MutationCtx,
  message: Doc<'messages'>,
  parts: unknown[],
) {
  // The whole edit has to fit the collapsed segments
  assertSegmentFits(parts)

  const segments = await listSelectedSegments(ctx, message)
  const head = segments[0]
  if (!head) error('Version not found', 404)

  await removeDeliveriesForMessage(ctx, message._id, message.selectedVersion)

  await releaseEvaluation(ctx, head.promptEvaluationId)
  await Promise.all([
    ctx.db.patch(head._id, {
      promptEvaluationId: undefined,
      memorySnapshots: undefined,
      segmentIndex: 0,
      parts,
      transcriptSizeBytes: transcriptSegmentSize({ parts }),
      searchText: searchTextFromParts(parts),
    }),
    clearStreamDeltas(ctx, head._id),
  ])
  const collapsed = segments.slice(1)
  const generatePreviews = canGenerateLinkPreviews(message)

  if (generatePreviews) {
    await reconcileLinkPreviews(ctx, head, parts, collapsed)
  }
  for (const row of collapsed) {
    await releaseEvaluation(ctx, row.promptEvaluationId)
    if (!generatePreviews) await deleteLinkPreviewImages(ctx, row)
    await clearStreamDeltas(ctx, row._id)
    await ctx.db.delete(row._id)
  }

  const contextEligible = isContextEligible(parts)
  await ctx.db.patch(message._id, { contextEligible })
  await invalidatePartsChange(ctx, message, contextEligible)
}

/** Replaces one segment's parts, re-deriving the doc's eligibility. */
export async function setSegmentParts(
  ctx: MutationCtx,
  message: Doc<'messages'>,
  row: Doc<'messageContents'>,
  parts: unknown[],
  evaluationId?: Id<'promptEvaluations'>,
) {
  if (row.promptEvaluationId && !evaluationId) {
    parts = replaceEvaluationPlaceholders(parts, 'Prompt evaluation stopped')
  }
  assertSegmentFits(parts)

  if (row.promptEvaluationId !== evaluationId) {
    await releaseEvaluation(ctx, row.promptEvaluationId)
  }

  const memorySnapshots = retainedMemorySnapshots(row.memorySnapshots, parts)
  await Promise.all([
    ctx.db.patch(row._id, {
      parts,
      transcriptSizeBytes: transcriptSegmentSize({ parts, memorySnapshots }),
      memorySnapshots,
      searchText: message.hidden ? undefined : searchTextFromParts(parts),
      promptEvaluationId: evaluationId,
    }),
    clearStreamDeltas(ctx, row._id),
  ])

  const status = row.version === message.selectedVersion ? message.status : 'done'

  if (canGenerateLinkPreviews({ ...message, status })) {
    await reconcileLinkPreviews(ctx, row, parts)
  }

  if (row.version !== message.selectedVersion) return

  const segments = await listSelectedSegments(ctx, message)
  const contextEligible = segments.some((segment) => segment.parts.length > 0)
  await ctx.db.patch(message._id, { contextEligible })
  await invalidatePartsChange(ctx, message, contextEligible)
}

/** Points the message at another version and updates the denormalized fields. */
export async function setSelectedVersion(
  ctx: MutationCtx,
  message: Doc<'messages'>,
  version: number,
) {
  const segments = await listSegments(ctx, message._id, version)
  const head = segments[0]
  if (!head) error('Version not found', 404)

  const contextEligible = segments.some((segment) => segment.parts.length > 0)
  await ctx.db.patch(message._id, {
    selectedVersion: version,
    contextEligible,
    metadata: mergeSegmentMetadata(segments),
  })
  await invalidatePartsChange(ctx, message, contextEligible)
}

/** Deletes every content row of a message, releasing its tool-output blobs. */
export async function deleteVersions(
  ctx: MutationCtx,
  messageId: Id<'messages'>,
) {
  await removeDeliveriesForMessage(ctx, messageId)
  await removeShellReferences(ctx, messageId)
  await removeMcpOperations(ctx, messageId)
  await removeExecResultsForMessage(ctx, messageId)
  const rows = await listAllRows(ctx, messageId)
  const message = await ctx.db.get(messageId)
  for (const row of rows) {
    if (message) await removePresentationParts(ctx, message, row.parts)
    await releaseEvaluation(ctx, row.promptEvaluationId)
    await deleteLinkPreviewImages(ctx, row)
    for (const storageId of collectToolOutputStorageIds(row.parts)) {
      await ctx.storage.delete(storageId).catch(() => {})
    }
    await clearStreamDeltas(ctx, row._id)
    await ctx.db.delete(row._id)
  }
}

/** Merges segment metadata into a whole turn metadata. */
export function mergeSegmentMetadata(
  rows: { metadata?: Doc<'messages'>['metadata'] }[],
): Doc<'messages'>['metadata'] {
  let duration: number | undefined
  let toolErrors: string[] | undefined
  let warnings: string[] | undefined
  let usage: TokenUsage | undefined
  let errorMessage: string | undefined
  let recalledMemories: NonNullable<Doc<'messages'>['metadata']>['recalledMemories']
  let replayRecalledMemories: true | undefined

  for (const { metadata } of rows) {
    if (!metadata) continue
    if (metadata.duration !== undefined) {
      duration = (duration ?? 0) + metadata.duration
    }
    if (metadata.toolErrors?.length) {
      toolErrors = [...new Set([...(toolErrors ?? []), ...metadata.toolErrors])]
    }
    if (metadata.warnings?.length) {
      warnings = [...new Set([...(warnings ?? []), ...metadata.warnings])]
    }
    if (metadata.usage !== undefined) usage = metadata.usage
    if (!recalledMemories && metadata.recalledMemories) {
      recalledMemories = metadata.recalledMemories
      replayRecalledMemories = metadata.replayRecalledMemories
    }
    if (metadata.error !== undefined) errorMessage = metadata.error
  }

  const merged = {
    ...(recalledMemories && { recalledMemories }),
    ...(replayRecalledMemories && { replayRecalledMemories }),
    duration,
    toolErrors,
    warnings,
    usage,
    error: errorMessage,
  }
  return Object.values(merged).some((value) => value !== undefined)
    ? merged
    : undefined
}
