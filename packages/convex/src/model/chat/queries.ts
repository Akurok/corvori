import {
  MESSAGE_WINDOW_BUDGET_BYTES,
  MESSAGE_WINDOW_MAX_ROWS,
} from '@cv/core/const'
import { attachmentReplyCount } from '@cv/core/reply-quote'
import { serializedSize } from '@cv/core/utils/size'
import { isSavedExecResult, transcriptExecPart } from '@cv/core/workspace/exec'
import { type IndexKey, getPage } from 'convex-helpers/server/pagination'
import type { PaginationOptions } from 'convex/server'

import type { Doc, Id } from '../../_generated/dataModel'
import type { AuthQueryCtx } from '../../functions'
import schema from '../../schema'
import type { TranscriptLinkPreview } from '../../validators/linkPreviews'
import type { MessageWindowArgs } from '../../validators/messages'
import { visibleMessageChangeSet } from '../changes/visibility'
import { transcriptLinkPreviews } from '../linkPreviews/records'
import {
  getActiveSegmentRow,
  getSegmentRow,
  listSegmentsBefore,
  listSelectedSegments,
  withParts,
} from '../messageContents'
import { notATranscriptMarker, textFromParts } from '../messages'
import { authorResolver } from '../session/authorProfiles'
import * as Memberships from '../session/memberships'
import { hasOutputRef, isCompletedMemoryUpdate } from '../stream/toolOutput'
import { activeStreamView } from '../stream/view'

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
  const member = await Memberships.getMember(ctx, sessionId, ctx.userId)
  if (!member) return []

  const messages = await ctx.db
    .query('messages')
    .withIndex('by_sessionId_status_contextEligible', (q) =>
      q.eq('sessionId', sessionId).eq('status', 'processing'),
    )
    .collect()

  const segments = await Promise.all(
    messages.map(async (message) => {
      const row =
        message.activeSegmentIndex === undefined
          ? await getActiveSegmentRow(ctx, message)
          : await getSegmentRow(
              ctx,
              message._id,
              message.selectedVersion,
              message.activeSegmentIndex,
            )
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
  const member = await Memberships.getMember(ctx, sessionId, ctx.userId)
  if (!member) {
    return { page: [], hasOlder: false, hasNewer: false, atTail: true }
  }

  if (range)
    return readWindowRange(ctx, sessionId, range, direction, limit, budgetBytes)

  const position = await resolveWindowPosition(ctx, sessionId, anchor)
  if (anchor && position === undefined) {
    return { page: [], hasOlder: false, hasNewer: false, atTail: false }
  }

  const sessionPrefix: IndexKey = [sessionId]
  const boundary: IndexKey | undefined =
    position === undefined ? undefined : [sessionId, position]
  const rowCap = Math.min(limit, MESSAGE_WINDOW_MAX_ROWS)
  const budget =
    budgetBytes === undefined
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
    const { messages, trimmed } = await joinSegmentsWithinBudget(
      ctx,
      result.page,
      budget,
      {
        direction: 'older',
        anchorSegment: anchorInclusive ? anchorSegment : undefined,
      },
    )
    const page = messages.reverse()
    const hasNewer =
      (boundary
        ? await messagesExistBeyond(
            ctx,
            sessionPrefix,
            boundary,
            'newer',
            !anchorInclusive,
          )
        : false) ||
      (page.at(-1)?.hasNewerSegments ?? false)

    return {
      page,
      hasOlder:
        result.hasMore || trimmed || (page[0]?.hasOlderSegments ?? false),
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
  const { messages, trimmed } = await joinSegmentsWithinBudget(
    ctx,
    result.page,
    budget,
    {
      direction: 'newer',
      anchorSegment: anchorInclusive ? anchorSegment : undefined,
    },
  )
  const hasOlder =
    (boundary
      ? await messagesExistBeyond(
          ctx,
          sessionPrefix,
          boundary,
          'older',
          !anchorInclusive,
        )
      : false) ||
    (messages[0]?.hasOlderSegments ?? false)
  const hasNewer =
    result.hasMore || trimmed || (messages.at(-1)?.hasNewerSegments ?? false)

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
  const boundaryRows =
    Number((lower?.segmentIndex ?? 0) > 0) +
    Number((upper?.segmentIndex ?? 0) > 0)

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

  const hasOlder =
    (older && hasMoreInRange) ||
    (first?.hasOlderSegments ?? false) ||
    ((first || lower) &&
      (await messagesExistBeyond(
        ctx,
        prefix,
        first ? [...prefix, first.position] : lowerKey,
        'older',
        !first && (lower?.segmentIndex ?? 0) > 0,
      ))) ||
    false

  const hasNewer =
    (!older && hasMoreInRange) ||
    (last?.hasNewerSegments ?? false) ||
    ((last || upper) &&
      (await messagesExistBeyond(
        ctx,
        prefix,
        last ? [...prefix, last.position] : upperKey,
        'newer',
        !last,
      ))) ||
    false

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
    edge.selectedVersion !== undefined &&
    edge.selectedVersion !== row.selectedVersion
  )
    return 0
  return edge.segmentIndex
}

type SegmentJoinOptions = {
  direction: 'older' | 'newer'
  anchorSegment?: number
  range?: MessageWindowRange
  maxRows?: number
}

/**
 * Joins rows with their selected segments, stopping once the accumulated size
 * passes the budget. Always yields at least one segment.
 */
export async function joinSegmentsWithinBudget(
  ctx: AuthQueryCtx,
  rows: Doc<'messages'>[],
  budget: number | undefined,
  { direction, anchorSegment, range, maxRows }: SegmentJoinOptions,
): Promise<{ messages: WindowMessage[]; trimmed: boolean }> {
  const messages: WindowMessage[] = []
  let total = 0
  let loadedCount = 0

  const exhausted = () =>
    budget !== undefined && loadedCount > 0 && total >= budget

  for (const [index, row] of rows.entries()) {
    if (exhausted()) return { messages, trimmed: true }

    const activeSegmentIndex =
      row.status === 'processing' ? row.activeSegmentIndex : undefined
    const stableSegments =
      activeSegmentIndex === undefined
        ? await listSelectedSegments(ctx, row)
        : await listSegmentsBefore(ctx, row, activeSegmentIndex)
    const allSegments =
      activeSegmentIndex === undefined
        ? stableSegments
        : [
            ...stableSegments,
            {
              messageId: row._id,
              sessionId: row.sessionId,
              version: row.selectedVersion,
              segmentIndex: activeSegmentIndex,
              parts: [],
            },
          ]

    // The anchor message may enter the page mid message
    const lower = segmentBoundary(range?.lower, row)
    const upper = segmentBoundary(range?.upper, row)
    const anchor = index === 0 ? anchorSegment : undefined
    const sliced = allSegments.filter(({ segmentIndex }) => {
      if (lower !== undefined && segmentIndex < lower) return false
      if (upper !== undefined && segmentIndex >= upper) return false
      if (anchor === undefined) return true
      return direction === 'older'
        ? segmentIndex <= anchor
        : segmentIndex >= anchor
    })

    // A version change may leave a segment boundary outside the current version.
    if (sliced.length === 0 && (lower !== undefined || upper !== undefined)) {
      const includesEmptyMessage =
        allSegments.length === 0 &&
        (lower === undefined || lower === 0) &&
        (upper === undefined || upper > 0)
      if (!includesEmptyMessage) continue
    }

    if (maxRows !== undefined && messages.length >= maxRows)
      return { messages, trimmed: true }

    const ordered = direction === 'older' ? [...sliced].reverse() : sliced

    // The message doc itself also counts towards the budget
    total += serializedSize(row)

    const loaded: WindowSegment[] = []
    let partial = false
    for (const segment of ordered) {
      if (exhausted()) {
        partial = true
        break
      }
      const parts = transcriptParts(segment)
      const linkPreviews =
        'linkPreviews' in segment && segment.linkPreviews
          ? await transcriptLinkPreviews(ctx, segment.linkPreviews)
          : undefined
      const sizeBytes = serializedSize(parts) + serializedSize(linkPreviews)
      loaded.push({
        segmentIndex: segment.segmentIndex,
        parts,
        sizeBytes,
        ...(linkPreviews && { linkPreviews }),
        ...(segment.segmentIndex === activeSegmentIndex && { live: true }),
      })
      total += sizeBytes
      loadedCount++
    }

    if (loaded.length === 0 && sliced.length > 0) {
      // Budget ran out before any segment of this message fit
      return { messages, trimmed: true }
    }

    const ascending = direction === 'older' ? loaded.reverse() : loaded
    const segments =
      ascending.length > 0
        ? ascending
        : [{ segmentIndex: 0, parts: [], sizeBytes: 0 }]

    const minLoaded = segments[0].segmentIndex
    const maxLoaded = segments[segments.length - 1].segmentIndex
    // The stored flag can outlive a capture or refer to another version.
    const changeSet = row.hasChanges
      ? await visibleMessageChangeSet(ctx, row._id, row.selectedVersion)
      : null
    messages.push({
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
    })

    if (partial) return { messages, trimmed: true }
  }

  return { messages, trimmed: false }
}

type TranscriptSegment = Pick<Doc<'messageContents'>, 'parts' | 'memorySnapshots'>

/** Prepares client-facing parts while preserving their stored indices. */
function transcriptParts({ parts, memorySnapshots }: TranscriptSegment): unknown[] {
  const previous = memorySnapshots && new Map(
    memorySnapshots.map(({ callId, text }) => [callId, text]),
  )
  return parts.map((part) => {
    if (previous && isCompletedMemoryUpdate(part)) {
      const previousMemoryText = previous.get(part.toolCallId)
      if (previousMemoryText !== undefined) return { ...part, previousMemoryText }
    }
    if (isSnapshottedFileLink(part)) {
      const { snapshot: _snapshot, ...rest } = part
      return rest
    }
    if (isSnapshottedPlanLink(part)) {
      // Keep the status for the client, drop the plan content
      return { ...part, snapshot: { status: part.snapshot.status } }
    }
    return transcriptExecPart(part)
  })
}

function isSnapshottedFileLink(
  part: unknown,
): part is { type: 'file-link'; snapshot?: unknown } {
  return (
    typeof part === 'object' &&
    part !== null &&
    (part as { type?: unknown }).type === 'file-link' &&
    'snapshot' in part
  )
}

function isSnapshottedPlanLink(
  part: unknown,
): part is { type: 'plan-link'; snapshot: { status: string } } {
  if (
    typeof part !== 'object' ||
    part === null ||
    (part as { type?: unknown }).type !== 'plan-link'
  ) {
    return false
  }
  const snapshot = (part as { snapshot?: unknown }).snapshot
  return typeof snapshot === 'object' && snapshot !== null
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
  const member = await Memberships.getMember(ctx, sessionId, ctx.userId)
  if (!member || !term.trim()) {
    return { page: [], isDone: true, continueCursor: '' }
  }

  const result = await ctx.db
    .query('messageContents')
    .withSearchIndex('search_contents', (q) =>
      q.search('searchText', term).eq('sessionId', sessionId),
    )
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
  await Memberships.requireMember(ctx, sessionId, ctx.userId)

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
      ),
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
  const member = await Memberships.getMember(ctx, sessionId, ctx.userId)
  if (!member) return null
  return activeStreamView(await Memberships.getActiveStream(ctx, sessionId))
}

export async function getToolOutputUrl(
  ctx: AuthQueryCtx,
  { messageId, toolCallId }: { messageId: Id<'messages'>; toolCallId: string },
) {
  const message = await ctx.db.get(messageId)
  if (!message) return null

  const member = await Memberships.getMember(ctx, message.sessionId, ctx.userId)
  if (!member) return null

  const joined = await withParts(ctx, message)
  const part = joined.parts.find(
    (candidate) =>
      hasOutputRef(candidate) && !isSavedExecResult(candidate)
      && (candidate as { toolCallId?: string }).toolCallId === toolCallId,
  )
  if (!part || !hasOutputRef(part)) return null

  return ctx.storage.getUrl(part.outputRef)
}
