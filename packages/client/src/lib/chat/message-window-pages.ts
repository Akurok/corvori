import { api } from '@cv/convex/_generated/api'
import type { Id } from '@cv/convex/_generated/dataModel'
import { MESSAGE_PAGE_BUDGET_BYTES, MESSAGE_PAGE_MAX_ROWS, MESSAGE_WINDOW_BUDGET_BYTES, MESSAGE_WINDOW_MAX_ROWS } from '@cv/core/const'
import type { RequestForQueries } from 'convex/react'
import type { FunctionArgs, FunctionReturnType } from 'convex/server'

export type WindowArgs = FunctionArgs<typeof api.chat.messagesWindow>
export type WindowResult = FunctionReturnType<typeof api.chat.messagesWindow>
export type WindowRange = NonNullable<WindowArgs['range']>

type Edge = NonNullable<WindowRange['lower']>
type Entry = WindowResult['page'][number]
type Responses = Record<string, WindowResult | Error | undefined>

export type WindowPage = {
  range: WindowRange
  data?: WindowResult
  split?: WindowPage[]
}

export function rangeForPage(data: WindowResult): WindowRange {
  const first = data.page[0]
  const last = data.page.at(-1)
  return {
    ...(data.hasOlder
      && first && {
      lower: {
        position: first.position,
        segmentIndex: first.segments[0].segmentIndex,
        selectedVersion: first.selectedVersion,
      },
    }),
    ...(data.hasNewer && last && { upper: afterMessage(last) }),
  }
}

function afterMessage(message: Entry): Edge {
  return {
    position: message.position,
    segmentIndex: message.segments.at(-1)!.segmentIndex + 1,
    selectedVersion: message.selectedVersion,
  }
}

/** Initial live-tail request shared by bootstrap and session prewarming. */
export function initialLiveWindowArgs(sessionId: Id<'sessions'>): WindowArgs {
  return {
    sessionId,
    anchor: null,
    direction: 'older',
    limit: MESSAGE_WINDOW_MAX_ROWS,
    budgetBytes: MESSAGE_PAGE_BUDGET_BYTES,
  }
}

export function rangeRequest(
  sessionId: Id<'sessions'>,
  range: WindowRange,
  direction: WindowArgs['direction'],
  discover = false,
) {
  return {
    query: api.chat.messagesWindow,
    args: {
      sessionId,
      anchor: null,
      direction,
      range,
      limit: discover ? MESSAGE_PAGE_MAX_ROWS : MESSAGE_WINDOW_MAX_ROWS,
      budgetBytes: discover
        ? MESSAGE_PAGE_BUDGET_BYTES
        : MESSAGE_WINDOW_BUDGET_BYTES,
    } satisfies WindowArgs,
  }
}

function rangeKey(range: WindowRange) {
  return JSON.stringify([range.lower ?? null, range.upper ?? null])
}

export function watchWindowPages(
  session: Id<'sessions'>,
  pages: WindowPage[],
  queries: RequestForQueries,
) {
  for (const page of pages) {
    if (page.split) watchWindowPages(session, page.split, queries)
    else {
      queries[rangeKey(page.range)] = rangeRequest(session, page.range, 'newer')
    }
  }
}

export function updateWindowPages(
  pages: WindowPage[],
  responses: Responses,
): WindowPage[] {
  const next = pages.flatMap((page) => updateWindowPage(page, responses))
  return pages.length === next.length
      && pages.every((page, i) => page === next[i])
    ? pages
    : next
}

function updateWindowPage(
  page: WindowPage,
  responses: Responses,
): WindowPage[] {
  if (page.split) {
    const children = updateWindowPages(page.split, responses)
    if (children.every((child) => child.data && !child.split)) return children
    return [children === page.split ? page : { ...page, split: children }]
  }

  const data = responses[rangeKey(page.range)]
  if (!data || data instanceof Error || data === page.data) return [page]
  if (!data.hasMoreInRange) return [{ ...page, data }]

  const last = data.page.at(-1)
  if (!last) return [page]
  const boundary = afterMessage(last)
  return [
    {
      ...page,
      split: [
        { range: { ...page.range, upper: boundary } },
        { range: { ...page.range, lower: boundary } },
      ],
    },
  ]
}

/** Pages meet inside a message when the request budget splits its segments. */
export function flattenWindowPages(pages: WindowResult[]): Entry[] {
  const messages = new Map<string, Entry>()
  for (const page of pages) {
    for (const entry of page.page) {
      const previous = messages.get(entry._id)
      if (!previous || previous.selectedVersion !== entry.selectedVersion) {
        messages.set(entry._id, entry)
        continue
      }
      const segments = new Map(
        previous.segments.map((part) => [part.segmentIndex, part]),
      )
      for (const part of entry.segments) segments.set(part.segmentIndex, part)
      const joined = [...segments.values()].sort(
        (a, b) => a.segmentIndex - b.segmentIndex,
      )
      messages.set(entry._id, {
        ...entry,
        segments: joined,
        sizeBytes: joined.reduce(
          (bytes, segment) => bytes + segment.sizeBytes,
          0,
        ),
        hasOlderSegments: previous.hasOlderSegments,
      })
    }
  }
  return [...messages.values()]
}
