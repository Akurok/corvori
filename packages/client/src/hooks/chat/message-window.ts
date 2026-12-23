import { useAccountId } from '@/hooks/account-scope'
import { useCachedQueries, useCachedQuery, useHasQueryCache } from '@/hooks/convex-cache'
import { hydrateLiveSegments } from '@/lib/chat/live-segments'
import type { MessageWindowMetadata, WindowAnchor, WindowControls } from '@/lib/chat/message-store'
import { appendMessageUploads, isOptimisticMessageId, useMessageUploads } from '@/lib/chat/message-uploads'
import { rememberLiveWindowRanges, restoreCachedLiveWindowPages } from '@/lib/chat/message-window-cache'
import { flattenWindowPages, initialLiveWindowArgs, rangeForPage, rangeRequest, updateWindowPages, watchWindowPages, type WindowArgs, type WindowPage, type WindowRange, type WindowResult } from '@/lib/chat/message-window-pages'
import { api } from '@cv/convex/_generated/api'
import type { Id } from '@cv/convex/_generated/dataModel'
import { MESSAGE_WINDOW_BUDGET_BYTES, MESSAGE_WINDOW_MAX_ROWS } from '@cv/core/const'
import { type RequestForQueries, useConvex } from 'convex/react'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { toast } from 'sonner'

type Jump = { kind: 'live' | 'head' } | { kind: 'seek'; target: WindowAnchor }

type Direction = WindowArgs['direction']

type State = {
  session: Id<'sessions'> | null
  jump: Jump
  pages: WindowPage[]
  held: WindowResult[]
  pending?: { direction: Direction; range: WindowRange }
  pageRevision: number
  resetKey: number
}

export type MessageWindow = {
  messages: WindowResult['page']
  meta: MessageWindowMetadata
  controls: WindowControls
}

function initialState(
  session: State['session'],
  pages: WindowPage[] = [],
): State {
  return {
    session,
    jump: { kind: 'live' },
    pages,
    held: [],
    pageRevision: 0,
    resetKey: 0,
  }
}

function initialRequest(sessionId: Id<'sessions'>, jump: Jump): WindowArgs {
  if (jump.kind === 'live') return initialLiveWindowArgs(sessionId)
  return {
    sessionId,
    anchor: jump.kind === 'seek' ? { messageId: jump.target._id } : null,
    ...(jump.kind === 'seek'
      && jump.target.segmentIndex !== undefined && {
      anchorSegment: jump.target.segmentIndex,
    }),
    direction: 'newer',
    limit: MESSAGE_WINDOW_MAX_ROWS,
    budgetBytes: MESSAGE_WINDOW_BUDGET_BYTES,
  }
}

function appendPage(
  state: State,
  direction: Direction,
  data: WindowResult,
): WindowPage[] {
  const { range } = state.pending!
  const loaded = rangeForPage(data)
  if (direction === 'older') {
    return [{ range: { ...loaded, ...range }, data }, ...state.pages]
  }
  return [...state.pages, { range: { ...loaded, ...range }, data }]
}

function unavailableSeek(
  anchor: WindowAnchor,
  page: WindowResult | undefined,
): MessageWindowMetadata['unavailableSeek'] {
  if (!page) return undefined

  const message = page.page.find(({ _id }) => _id === anchor._id)
  if (!message) return { ...anchor, missing: 'message' }

  const { segmentIndex } = anchor
  if (segmentIndex === undefined) return undefined

  const present = message.segments.some(
    (segment) => segment.segmentIndex === segmentIndex,
  )
  return present ? undefined : { ...anchor, missing: 'segment' }
}

/** Loaded ranges remain subscribed until a jump or session change resets them. */
export function useMessageWindow(
  sessionId: Id<'sessions'> | null,
): MessageWindow {
  const convex = useConvex()
  const accountId = useAccountId()
  const hasQueryCache = useHasQueryCache()

  const restorePages = (target: Id<'sessions'> | null): WindowPage[] =>
    target && hasQueryCache
      ? (restoreCachedLiveWindowPages(convex, accountId, target) ?? [])
      : []

  const [stored, setState] = useState(() =>
    initialState(sessionId, restorePages(sessionId))
  )
  const state = stored.session === sessionId
    ? stored
    : initialState(sessionId, restorePages(sessionId))
  if (state !== stored) setState(state)

  const bootstrap = useCachedQuery(
    api.chat.messagesWindow,
    sessionId && state.pages.length === 0
      ? initialRequest(sessionId, state.jump)
      : 'skip',
  )
  const queries = useMemo(() => {
    const queries: RequestForQueries = {}
    if (!sessionId) return queries
    watchWindowPages(sessionId, state.pages, queries)
    if (state.pending) {
      const { range, direction } = state.pending
      queries.more = rangeRequest(sessionId, range, direction, true)
    }
    return queries
  }, [sessionId, state.pages, state.pending])
  const results = useCachedQueries(queries) as Record<
    string,
    WindowResult | Error | undefined
  >
  const liveSegments = useCachedQuery(
    api.chat.processingMessageSegments,
    sessionId ? { sessionId } : 'skip',
  )
  const uploads = useMessageUploads(sessionId)

  useEffect(() => {
    if (!hasQueryCache || !sessionId || state.jump.kind !== 'live') return
    rememberLiveWindowRanges(convex, accountId, sessionId, state.pages)
  }, [hasQueryCache, convex, accountId, sessionId, state.jump.kind, state.pages])

  if (state === stored) {
    const pages = updateWindowPages(state.pages, results)
    if (pages !== state.pages) {
      setState({ ...state, pages })
    } else if (
      !pages.length
      && bootstrap?.page.some((entry) => !isOptimisticMessageId(entry._id))
    ) {
      const confirmed = {
        ...bootstrap,
        page: bootstrap.page.filter(
          (entry) => !isOptimisticMessageId(entry._id),
        ),
      }
      setState({
        ...state,
        pages: [{ range: rangeForPage(confirmed), data: bootstrap }],
        held: [],
      })
    }
  }

  const more = results.more
  const pending = state.pending
  useEffect(() => {
    if (!pending || !more) return
    // Give the transcript a frame between consecutive cached pages.
    const frame = requestAnimationFrame(() => {
      if (more instanceof Error) toast.error('Could not load messages')
      setState((current) => {
        if (current.pending !== pending) return current
        return {
          ...current,
          pages: more instanceof Error
            ? current.pages
            : appendPage(current, pending.direction, more),
          pending: undefined,
          pageRevision: current.pageRevision + 1,
        }
      })
    })
    return () => cancelAnimationFrame(frame)
  }, [pending, more])

  const data = useMemo(() => {
    if (state.pages.length) {
      return state.pages.flatMap((page) => page.data ?? [])
    }
    return bootstrap ? [bootstrap] : state.held
  }, [bootstrap, state.pages, state.held])

  const hasFreshData = bootstrap !== undefined || state.pages.length > 0
  const atTail = hasFreshData && (data.at(-1)?.atTail ?? state.jump.kind === 'live')
  const waitingForJump = !hasFreshData && state.held.length > 0
  const canLoadOlder = hasFreshData && (data[0]?.hasOlder ?? false)
  const canLoadNewer = hasFreshData && (data.at(-1)?.hasNewer ?? false)

  const messages = useMemo(() => {
    const page = hydrateLiveSegments(
      flattenWindowPages(data),
      liveSegments ?? [],
    )
    return atTail ? appendMessageUploads(page, uploads) : page
  }, [data, liveSegments, atTail, uploads])

  const extend = useCallback(
    (direction: Direction) => {
      const edge = direction === 'older'
        ? state.pages[0]?.range.lower
        : state.pages.at(-1)?.range.upper
      const canLoad = direction === 'older' ? canLoadOlder : canLoadNewer
      if (!edge || !canLoad || state.pending) return false
      const range = direction === 'older' ? { upper: edge } : { lower: edge }
      setState((current) => {
        if (
          current.session !== state.session
          || current.resetKey !== state.resetKey
          || current.pending
        ) {
          return current
        }
        return { ...current, pending: { direction, range } }
      })
      return true
    },
    [state, canLoadOlder, canLoadNewer],
  )

  const jump = useCallback(
    (jump: Jump) => {
      setState((current) => ({
        ...current,
        jump,
        held: data,
        pages: [],
        pending: undefined,
        resetKey: current.resetKey + 1,
      }))
    },
    [data],
  )
  const controls = useMemo<WindowControls>(
    () => ({
      extendOlder: () => extend('older'),
      extendNewer: () => extend('newer'),
      returnToLatest: () => {
        if (!atTail) jump({ kind: 'live' })
      },
      returnToOldest: () => jump({ kind: 'head' }),
      anchorAround: (target) => {
        if (!isOptimisticMessageId(target._id)) jump({ kind: 'seek', target })
      },
    }),
    [extend, atTail, jump],
  )

  const meta = useMemo<MessageWindowMetadata>(
    () => ({
      pageRevision: state.pageRevision,
      navigationRevision: state.resetKey,
      isLoadingFirstPage: !hasFreshData && data.length === 0,
      unavailableSeek: state.jump.kind === 'seek'
        ? unavailableSeek(
          state.jump.target,
          bootstrap ?? state.pages[0]?.data,
        )
        : undefined,
      canLoadOlder,
      canLoadNewer,
      isAtLiveTail: atTail,
      isLoadingOlder: state.pending?.direction === 'older'
        || (waitingForJump && state.jump.kind === 'head'),
      isLoadingNewer: state.pending?.direction === 'newer'
        || (waitingForJump && state.jump.kind === 'live'),
    }),
    [
      state,
      bootstrap,
      hasFreshData,
      waitingForJump,
      data.length,
      canLoadOlder,
      canLoadNewer,
      atTail,
    ],
  )

  return { messages, meta, controls }
}
