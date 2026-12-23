import { MESSAGE_WINDOW_BUDGET_BYTES, MESSAGE_WINDOW_MAX_ROWS } from '@cv/core/const'
import { attachmentReplyCount } from '@cv/core/reply-quote'
import { serializedSize } from '@cv/core/utils/size'
import { isSavedExecResult } from '@cv/core/workspace/exec'
import { getPage, type IndexKey } from 'convex-helpers/server/pagination'
import type { PaginationOptions } from 'convex/server'

import type { Doc, Id } from '../../_generated/dataModel'
import type { AuthQueryCtx } from '../../functions'
import schema from '../../schema'
import type { TranscriptLinkPreview } from '../../validators/linkPreviews'
import type { MessageWindowArgs } from '../../validators/messages'
import { visibleMessageChangeSet } from '../changes/visibility'
import { transcriptLinkPreviews } from '../linkPreviews/records'
import { getActiveSegmentRow, getSegmentRow, listSegmentsBefore, listSelectedSegments, withParts } from '../messageContents'
import { notATranscriptMarker, textFromParts } from '../messages'
import { authorResolver } from '../session/authorProfiles'
import * as Memberships from '../session/memberships'
import { hydrateSegmentDeltas } from '../stream/deltas'
import { hasOutputRef } from '../stream/toolOutput'
import { activeStreamView } from '../stream/view'
import { EMPTY_TRANSCRIPT_PARTS_SIZE, transcriptParts } from './transcriptParts'

const SEGMENT_JOIN_BATCH_SIZE = 16

/** One loaded segment of a window message. */
export type WindowSegment = {
  segmentIndex: number
  parts: unknown[]
  linkPreviews?: TranscriptLinkPreview[]
  sizeBytes: number
  /** Placeholder hydrated by the dedicated processing segment query. */
  live?: boolean
}

/** A window message carrying an ascending contiguous slice of its segments. */
export type WindowMessage = Doc<'messages'> & {
  segments: WindowSegment[]
  /** File count for an attachment-only message, including unloaded segments. */
  attachmentReplyCount?: number
  /** Sum of the loaded segments' serialized sizes. */
  sizeBytes: number
  hasOlderSegments: boolean
  hasNewerSegments: boolean
}

export type MessageWindowRange = NonNullable<MessageWindowArgs['range']>

export type MessagesWindowResult = {
  /** Messages in ascending (oldest-first) order, joined with selected parts. */
  page: WindowMessage[]
  /** Whether messages exist older than the window's lower bound. */
  hasOlder: boolean
  /** Whether messages exist newer than the window's upper bound. */
  hasNewer: boolean
  /** Whether the window is pinned to the newest message (live mode). */
  atTail: boolean
  /** A ranged request hit a limit before reaching the end of its range. */
  hasMoreInRange?: boolean
}

export type ProcessingMessageSegment = {
  messageId: Id<'messages'>
  selectedVersion: number
  segment: WindowSegment
}

/** The bounded mutable tails excluded from the stable message window. */
export async function processingMessageSegments(
  ctx: AuthQueryCtx,
  { sessionId }: { sessionId: Id<'sessions'> },
): Promise<ProcessingMessageSegment[]> {
  const access = await Memberships.getAccess(ctx, sessionId, ctx.userId)
  if (!access) return []

  const messages = await ctx.db
    .query('messages')
    .withIndex('by_sessionId_status_contextEligible',
      (q) => q.eq('sessionId', sessionId).eq('status', 'processing'))
    .collect()

  const segments = await Promise.all(
    messages.map(async (message) => {
      const rawRow = message.activeSegmentIndex === undefined
        ? await getActiveSegmentRow(ctx, message)
        : await getSegmentRow(
          ctx,
          message._id,
          message.selectedVersion,
          message.activeSegmentIndex,
        )
      const row = await hydrateSegmentDeltas(ctx, rawRow)
      if (!row) return null
      const parts = transcriptParts(row)
      return {
        messageId: message._id,
        selectedVersion: message.selectedVersion,
        segment: {
          segmentIndex: row.segmentIndex,
          parts,
          sizeBytes: serializedSize(parts),
        },
      }
    }),
  )

  return segments.filter((segment) => segment !== null)
}

/** A bounded, reactive slice of a session's messages backed by `getPage`. */
export async function messagesWindow(
  ctx: AuthQueryCtx,
  {
    sessionId,
    anchor,
    direction,
    limit,
    budgetBytes,
    anchorSegment,
    anchorInclusive = true,
    range,
  }: MessageWindowArgs,
): Promise<MessagesWindowResult> {
  const access = await Memberships.getAccess(ctx, sessionId, ctx.userId)
  if (!access) {
    return { page: [], hasOlder: false, hasNewer: false, atTail: true }
  }

  if (range) {
    return readWindowRange(ctx, sessionId, range, direction, limit, budgetBytes)
  }

  const position = await resolveWindowPosition(ctx, sessionId, anchor)
  if (anchor && position === undefined) {
    return { page: [], hasOlder: false, hasNewer: false, atTail: false }
  }

  const sessionPrefix: IndexKey = [sessionId]
  const boundary: IndexKey | undefined = position === undefined
    ? undefined
    : [sessionId, position]
  const rowCap = Math.min(limit, MESSAGE_WINDOW_MAX_ROWS)
  const budget = budgetBytes === undefined
    ? undefined
    : Math.min(budgetBytes, MESSAGE_WINDOW_BUDGET_BYTES)

  if (direction === 'older') {
    const result = await getPage(ctx, {
      table: 'messages',
      index: 'by_sessionId_position',
      schema,
      order: 'desc',
      startIndexKey: boundary ?? sessionPrefix,
      startInclusive: anchorInclusive,
      endIndexKey: sessionPrefix,
      endInclusive: true,
      absoluteMaxRows: rowCap,
    })
    // Rows arrive anchor-first (newest first); join outward, then restore
    // ascending order
    const [{ messages, trimmed }, newerBeyond] = await Promise.all([
      joinSegmentsWithinBudget(ctx, result.page, budget, {
        direction: 'older',
        anchorSegment: anchorInclusive ? anchorSegment : undefined,
      }),
      boundary
        ? messagesExistBeyond(
          ctx,
          sessionPrefix,
          boundary,
          'newer',
          !anchorInclusive,
        )
        : Promise.resolve(false),
    ])
    const page = messages.reverse()
    const hasNewer = newerBeyond || (page.at(-1)?.hasNewerSegments ?? false)

    return {
      page,
      hasOlder: result.hasMore || trimmed || (page[0]?.hasOlderSegments ?? false),
      hasNewer,
      atTail: !hasNewer,
    }
  }

  const result = await getPage(ctx, {
    table: 'messages',
    index: 'by_sessionId_position',
    schema,
    order: 'asc',
    startIndexKey: boundary ?? sessionPrefix,
    startInclusive: anchorInclusive,
    endIndexKey: sessionPrefix,
    endInclusive: true,
    absoluteMaxRows: rowCap,
  })
  const [{ messages, trimmed }, olderBeyond] = await Promise.all([
    joinSegmentsWithinBudget(ctx, result.page, budget, {
      direction: 'newer',
      anchorSegment: anchorInclusive ? anchorSegment : undefined,
    }),
    boundary
      ? messagesExistBeyond(
        ctx,
        sessionPrefix,
        boundary,
        'older',
        !anchorInclusive,
      )
      : Promise.resolve(false),
  ])
  const hasOlder = olderBeyond || (messages[0]?.hasOlderSegments ?? false)
  const hasNewer = result.hasMore || trimmed
    || (messages.at(-1)?.hasNewerSegments ?? false)

  return {
    page: messages,
    hasOlder,
    hasNewer,
    atTail: !hasNewer,
  }
}

async function readWindowRange(
  ctx: AuthQueryCtx,
  sessionId: Id<'sessions'>,
  range: MessageWindowRange,
  direction: MessageWindowArgs['direction'],
  limit: number,
  budgetBytes: number | undefined,
): Promise<MessagesWindowResult> {
  const prefix: IndexKey = [sessionId]
  const { lower, upper } = range
  const lowerKey = lower ? [...prefix, lower.position] : prefix
  const upperKey = upper ? [...prefix, upper.position] : prefix
  const includeUpperRow = upper === undefined || upper.segmentIndex > 0
  const older = direction === 'older'
  const maxRows = Math.min(limit, MESSAGE_WINDOW_MAX_ROWS)

  // A partial edge can have no segments in this version. Allow each
  // segmented edge to be skipped without consuming a returned row.
  const boundaryRows = Number((lower?.segmentIndex ?? 0) > 0)
    + Number((upper?.segmentIndex ?? 0) > 0)

  const result = await getPage(ctx, {
    table: 'messages',
    index: 'by_sessionId_position',
    schema,
    order: older ? 'desc' : 'asc',
    startIndexKey: older ? upperKey : lowerKey,
    startInclusive: !older || includeUpperRow,
    endIndexKey: older ? lowerKey : upperKey,
    endInclusive: older || includeUpperRow,
    absoluteMaxRows: maxRows + boundaryRows,
  })

  const budget = Math.min(
    budgetBytes ?? MESSAGE_WINDOW_BUDGET_BYTES,
    MESSAGE_WINDOW_BUDGET_BYTES,
  )

  const { messages, trimmed } = await joinSegmentsWithinBudget(
    ctx,
    result.page,
    budget,
    { direction, range, maxRows },
  )

  const page = older ? messages.reverse() : messages
  const first = page[0]
  const last = page.at(-1)
  const hasMoreInRange = result.hasMore || trimmed

  const needOlderCheck = !(older && hasMoreInRange)
    && !(first?.hasOlderSegments ?? false)
    && Boolean(first || lower)
  const needNewerCheck = !(!older && hasMoreInRange)
    && !(last?.hasNewerSegments ?? false)
    && Boolean(last || upper)

  const [olderBeyond, newerBeyond] = await Promise.all([
    needOlderCheck
      ? messagesExistBeyond(
        ctx,
        prefix,
        first ? [...prefix, first.position] : lowerKey,
        'older',
        !first && (lower?.segmentIndex ?? 0) > 0,
      )
      : Promise.resolve(false),
    needNewerCheck
      ? messagesExistBeyond(
        ctx,
        prefix,
        last ? [...prefix, last.position] : upperKey,
        'newer',
        !last,
      )
      : Promise.resolve(false),
  ])

  const hasOlder = (older && hasMoreInRange) || (first?.hasOlderSegments ?? false)
    || olderBeyond
  const hasNewer = (!older && hasMoreInRange) || (last?.hasNewerSegments ?? false)
    || newerBeyond

  return { page, hasOlder, hasNewer, atTail: !hasNewer, hasMoreInRange }
}

async function resolveWindowPosition(
  ctx: AuthQueryCtx,
  sessionId: Id<'sessions'>,
  anchor: MessageWindowArgs['anchor'],
) {
  if (!anchor) return undefined
  if ('position' in anchor) return anchor.position

  const id = ctx.db.normalizeId('messages', anchor.messageId)
  if (!id) return undefined
  const message = await ctx.db.get(id)
  return message?.sessionId === sessionId ? message.position : undefined
}

function segmentBoundary(
  edge: MessageWindowRange['lower'],
  row: Doc<'messages'>,
): number | undefined {
  if (!edge || edge.position !== row.position) return undefined
  // A segment cursor within a previous version becomes a message boundary.
  if (
    edge.selectedVersion !== undefined
    && edge.selectedVersion !== row.selectedVersion
  ) {
    return 0
  }
  return edge.segmentIndex
}

type SegmentJoinOptions = {
  direction: 'older' | 'newer'
  anchorSegment?: number
  range?: MessageWindowRange
  maxRows?: number
}

type SegmentCandidate =
  | Doc<'messageContents'>
  | {
    messageId: Id<'messages'>
    sessionId: Id<'sessions'>
    version: number
    segmentIndex: number
    parts: unknown[]
    transcriptSizeBytes?: number
  }

type PreparedRow = {
  row: Doc<'messages'>
  activeSegmentIndex: number | undefined
  stableSegments: Doc<'messageContents'>[]
  allSegments: SegmentCandidate[]
  sliced: SegmentCandidate[]
  ordered: SegmentCandidate[]
  skip: boolean
}

type KeptRow = {
  row: Doc<'messages'>
  stableSegments: Doc<'messageContents'>[]
  allSegments: SegmentCandidate[]
  segments: WindowSegment[]
}

/** Loads segment rows and link preview URLs for one batch in parallel. */
async function prepareSegmentBatch(
  ctx: AuthQueryCtx,
  batch: Doc<'messages'>[],
  offset: number,
  { direction, anchorSegment, range }: SegmentJoinOptions,
) {
  const loaded = await Promise.all(
    batch.map((row) => {
      const activeSegmentIndex = row.status === 'processing'
        ? row.activeSegmentIndex
        : undefined
      return activeSegmentIndex === undefined
        ? listSelectedSegments(ctx, row)
        : listSegmentsBefore(ctx, row, activeSegmentIndex)
    }),
  )

  const prepared: PreparedRow[] = batch.map((row, batchIndex) => {
    const activeSegmentIndex = row.status === 'processing'
      ? row.activeSegmentIndex
      : undefined
    const stableSegments = loaded[batchIndex]
    const allSegments: SegmentCandidate[] = activeSegmentIndex === undefined
      ? stableSegments
      : [
        ...stableSegments,
        {
          messageId: row._id,
          sessionId: row.sessionId,
          version: row.selectedVersion,
          segmentIndex: activeSegmentIndex,
          parts: [],
          transcriptSizeBytes: EMPTY_TRANSCRIPT_PARTS_SIZE,
        },
      ]

    // The anchor message may enter the page mid message
    const lower = segmentBoundary(range?.lower, row)
    const upper = segmentBoundary(range?.upper, row)
    const anchor = offset + batchIndex === 0 ? anchorSegment : undefined
    const sliced = allSegments.filter(({ segmentIndex }) => {
      if (lower !== undefined && segmentIndex < lower) return false
      if (upper !== undefined && segmentIndex >= upper) return false
      if (anchor === undefined) return true
      return direction === 'older'
        ? segmentIndex <= anchor
        : segmentIndex >= anchor
    })

    // A version change may leave a segment boundary outside the current version.
    const outOfRange = sliced.length === 0 && (lower !== undefined || upper !== undefined)
    const includesEmptyMessage = allSegments.length === 0
      && (lower === undefined || lower === 0)
      && (upper === undefined || upper > 0)

    const ordered = direction === 'older' ? [...sliced].reverse() : sliced
    return {
      row,
      activeSegmentIndex,
      stableSegments,
      allSegments,
      sliced,
      ordered,
      skip: outOfRange && !includesEmptyMessage,
    }
  })

  const previewTargets: Doc<'messageContents'>[] = []
  for (const item of prepared) {
    if (item.skip) continue
    for (const segment of item.ordered) {
      if ('linkPreviews' in segment && segment.linkPreviews) {
        previewTargets.push(segment)
      }
    }
  }

  const previewsBySegment = new Map<
    SegmentCandidate,
    TranscriptLinkPreview[] | undefined
  >()
  if (previewTargets.length > 0) {
    const resolved = await Promise.all(
      previewTargets.map((segment) => transcriptLinkPreviews(ctx, segment.linkPreviews)),
    )
    for (const [index, segment] of previewTargets.entries()) {
      previewsBySegment.set(segment, resolved[index])
    }
  }

  return { prepared, previewsBySegment }
}

/** Finalizes kept rows, resolving change-set visibility in parallel. */
async function materializeKeptRows(
  ctx: AuthQueryCtx,
  kept: KeptRow[],
): Promise<WindowMessage[]> {
  const changeSets = await Promise.all(
    kept.map(({ row }) =>
      row.hasChanges
        ? visibleMessageChangeSet(ctx, row._id, row.selectedVersion)
        : Promise.resolve(null)
    ),
  )

  return kept.map((item, index) => {
    const { row, stableSegments, allSegments, segments } = item
    const minLoaded = segments[0].segmentIndex
    const maxLoaded = segments[segments.length - 1].segmentIndex
    // The stored flag can outlive a capture or refer to another version.
    const changeSet = changeSets[index]
    return {
      ...row,
      ...(row.hasChanges && { hasChanges: changeSet !== null }),
      segments,
      attachmentReplyCount: attachmentReplyCount(
        stableSegments.map(({ parts }) => parts),
      ),
      sizeBytes: segments.reduce((sum, segment) => sum + segment.sizeBytes, 0),
      hasOlderSegments: allSegments.some(
        (segment) => segment.segmentIndex < minLoaded,
      ),
      hasNewerSegments: allSegments.some(
        (segment) => segment.segmentIndex > maxLoaded,
      ),
    }
  })
}

/**
 * Joins rows with their selected segments, stopping once the accumulated size
 * passes the budget. Always yields at least one segment.
 */
export async function joinSegmentsWithinBudget(
  ctx: AuthQueryCtx,
  rows: Doc<'messages'>[],
  budget: number | undefined,
  options: SegmentJoinOptions,
): Promise<{ messages: WindowMessage[]; trimmed: boolean }> {
  const { direction, maxRows } = options
  const messages: WindowMessage[] = []
  let total = 0
  let loadedCount = 0

  const exhausted = () => budget !== undefined && loadedCount > 0 && total >= budget

  for (let offset = 0; offset < rows.length; offset += SEGMENT_JOIN_BATCH_SIZE) {
    if (exhausted()) return { messages, trimmed: true }

    const batch = rows.slice(offset, offset + SEGMENT_JOIN_BATCH_SIZE)
    const { prepared, previewsBySegment } = await prepareSegmentBatch(
      ctx,
      batch,
      offset,
      options,
    )

    const kept: KeptRow[] = []
    let trimmed = false

    for (const item of prepared) {
      if (exhausted()) {
        trimmed = true
        break
      }
      if (item.skip) continue
      if (maxRows !== undefined && messages.length + kept.length >= maxRows) {
        trimmed = true
        break
      }

      // The message doc itself also counts towards the budget
      total += serializedSize(item.row)

      const loaded: WindowSegment[] = []
      let partial = false
      for (const segment of item.ordered) {
        if (exhausted()) {
          partial = true
          break
        }
        const parts = transcriptParts(segment)
        const linkPreviews = previewsBySegment.get(segment)
        const partsBytes = segment.transcriptSizeBytes ?? serializedSize(parts)
        const sizeBytes = partsBytes + (linkPreviews ? serializedSize(linkPreviews) : 0)
        loaded.push({
          segmentIndex: segment.segmentIndex,
          parts,
          sizeBytes,
          ...(linkPreviews && { linkPreviews }),
          ...(segment.segmentIndex === item.activeSegmentIndex && {
            live: true,
          }),
        })
        total += sizeBytes
        loadedCount++
      }

      if (loaded.length === 0 && item.sliced.length > 0) {
        // Budget ran out before any segment of this message fit
        trimmed = true
        break
      }

      const ascending = direction === 'older' ? loaded.reverse() : loaded
      const segments = ascending.length > 0
        ? ascending
        : [{ segmentIndex: 0, parts: [], sizeBytes: 0 }]

      kept.push({
        row: item.row,
        stableSegments: item.stableSegments,
        allSegments: item.allSegments,
        segments,
      })

      if (partial) {
        trimmed = true
        break
      }
    }

    if (kept.length > 0) {
      messages.push(...(await materializeKeptRows(ctx, kept)))
    }
    if (trimmed) return { messages, trimmed: true }
  }

  return { messages, trimmed: false }
}

/** Check if any message sits beyond a boundary key. */
async function messagesExistBeyond(
  ctx: AuthQueryCtx,
  sessionPrefix: IndexKey,
  key: IndexKey,
  direction: 'older' | 'newer',
  inclusive = false,
): Promise<boolean> {
  const result = await getPage(ctx, {
    table: 'messages',
    index: 'by_sessionId_position',
    schema,
    order: direction === 'older' ? 'desc' : 'asc',
    startIndexKey: key,
    startInclusive: inclusive,
    endIndexKey: sessionPrefix,
    endInclusive: true,
    absoluteMaxRows: 1,
  })
  return result.page.length > 0
}

export type MessageSearchResult = {
  _id: Id<'messages'>
  _creationTime: number
  /** Which segment of the message matched (for seek anchoring). */
  segmentIndex: number
  role: Doc<'messages'>['role']
  sender: Doc<'messages'>['sender']
  senderName: Doc<'messages'>['senderName']
  avatarId?: Id<'avatars'>
  text: string
}

export async function searchMessages(
  ctx: AuthQueryCtx,
  {
    sessionId,
    term,
    paginationOpts,
  }: {
    sessionId: Id<'sessions'>
    term: string
    paginationOpts: PaginationOptions
  },
) {
  const access = await Memberships.getAccess(ctx, sessionId, ctx.userId)
  if (!access || !term.trim()) {
    return { page: [], isDone: true, continueCursor: '' }
  }

  const result = await ctx.db
    .query('messageContents')
    .withSearchIndex('search_contents',
      (q) => q.search('searchText', term).eq('sessionId', sessionId))
    .paginate(paginationOpts)

  // Hits on non-selected versions are dropped (pages may run short)
  const resolveProfile = authorResolver(ctx, sessionId)
  const hits = await Promise.all(
    result.page.map(async (row) => {
      const message = await ctx.db.get(row.messageId)
      if (!message || row.version !== message.selectedVersion) return null
      const profile = await resolveProfile(message.sender)
      return toSearchResult(message, row, profile?.avatarId)
    }),
  )

  return {
    ...result,
    page: hits.filter((hit): hit is MessageSearchResult => hit !== null),
  }
}

function toSearchResult(
  message: Doc<'messages'>,
  row: Doc<'messageContents'>,
  avatarId: Id<'avatars'> | undefined,
): MessageSearchResult {
  return {
    _id: message._id,
    _creationTime: message._creationTime,
    segmentIndex: row.segmentIndex,
    role: message.role,
    sender: message.sender,
    senderName: message.senderName,
    avatarId,
    text: row.searchText ?? '',
  }
}

export async function listFirstHumanMessage(
  ctx: AuthQueryCtx,
  { sessionId }: { sessionId: Id<'sessions'> },
) {
  await Memberships.requireAccess(ctx, sessionId, ctx.userId)

  const message = await ctx.db
    .query('messages')
    .withIndex('by_sessionId_position', (q) => q.eq('sessionId', sessionId))
    .filter((q) =>
      q.or(
        q.eq(q.field('sender.type'), 'user'),
        q.and(
          q.eq(q.field('sender.type'), 'archived'),
          q.eq(q.field('role'), 'user'),
        ),
      )
    )
    .filter(notATranscriptMarker)
    .first()
  if (!message) return null

  const joined = await withParts(ctx, message)

  return textFromParts(joined.parts)
}

export async function getActiveStream(
  ctx: AuthQueryCtx,
  { sessionId }: { sessionId: Id<'sessions'> },
) {
  const access = await Memberships.getAccess(ctx, sessionId, ctx.userId)
  if (!access) return null
  return activeStreamView(await Memberships.getActiveStream(ctx, sessionId))
}

export async function getToolOutputUrl(
  ctx: AuthQueryCtx,
  { messageId, toolCallId }: { messageId: Id<'messages'>; toolCallId: string },
) {
  const message = await ctx.db.get(messageId)
  if (!message) return null

  const access = await Memberships.getAccess(ctx, message.sessionId, ctx.userId)
  if (!access) return null

  const joined = await withParts(ctx, message)
  const part = joined.parts.find(
    (candidate) =>
      hasOutputRef(candidate) && !isSavedExecResult(candidate)
      && (candidate as { toolCallId?: string }).toolCallId === toolCallId,
  )
  if (!part || !hasOutputRef(part)) return null

  return ctx.storage.getUrl(part.outputRef)
}
