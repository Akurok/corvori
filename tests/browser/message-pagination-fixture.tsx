import {
  MessageHighlightProvider,
  highlightTargetForRow,
  useMessageHighlightRef,
} from '@/components/chat/messages/message-highlight-context'
import type { ScrollDeps } from '@/components/chat/messages/message-list/deps'
import { MessageListContent } from '@/components/chat/messages/message-list/message-list-content'
import {
  MessageSeekProvider,
  type TranscriptHandle,
} from '@/components/chat/messages/message-seek-context'
import { MessageReplyReferences } from '@/components/chat/messages/reply-references'
import '@/globals.css'
import { useFollowEdges } from '@/hooks/chat/message-list/follow-edges'
import { useInitialPosition } from '@/hooks/chat/message-list/initial-position'
import { usePageScroll } from '@/hooks/chat/message-list/page-scroll'
import { useScrollPersistence } from '@/hooks/chat/message-list/scroll-persistence'
import { useSeek } from '@/hooks/chat/message-list/seek'
import { useWindowSlide } from '@/hooks/chat/message-list/window-slide'
import {
  type MessageWindow,
  useMessageWindow,
} from '@/hooks/chat/message-window'
import { useScroller } from '@/hooks/scroller'
import { type MessageStore, createMessageStore } from '@/lib/chat/message-store'
import { convertMessages } from '@/lib/chat/messages'
import { type MessageRow, segmentGroupsFor } from '@/lib/chat/rows'
import { projectWorkRows } from '@/lib/chat/work-rows'
import { workExpansion } from '@/lib/chat/work-state'
import { trackHeightSettle } from '@/lib/scroll-settle'
import type { Id } from '@cv/convex/_generated/dataModel'
import type { WindowMessage } from '@cv/convex/model/chat/queries'
import {
  MESSAGE_PAGE_MAX_ROWS,
  MESSAGE_SPLIT_BUDGET_BYTES,
} from '@cv/core/const'
import { ConvexProvider } from 'convex/react'
import {
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react'
import type { WindowVirtualizerHandle } from 'virtua'
import {
  messageWindowClient,
  readMessageWindow,
} from '~/tests/helpers/message-window-client'

import { clampedWindow } from './message-pagination-clamp-history'

const unit = MESSAGE_SPLIT_BUDGET_BYTES
const long = new URLSearchParams(location.search).has('long')
const pagingNewer = new URLSearchParams(location.search).has('pagingNewer')
const withText = new URLSearchParams(location.search).has('text')
const grouped = new URLSearchParams(location.search).has('grouped')
const persist = new URLSearchParams(location.search).has('persist')
const middle = new URLSearchParams(location.search).has('middle')
const clamped = new URLSearchParams(location.search).has('clamped')
const replies = new URLSearchParams(location.search).has('replies')

function message(time: number, segments = 1): WindowMessage {
  const loaded = Array.from({ length: segments }, (_, segmentIndex) => ({
    segmentIndex,
    sizeBytes: unit,
    parts:
      time === 0 || time === 13 || (segments > 1 && segmentIndex === 0)
        ? [
            {
              type: 'text',
              text:
                time === 13
                  ? 'Existing visible message'
                  : 'Older visible message',
            },
          ]
        : [
            {
              type: 'tool-read_file',
              toolCallId: `call${time}:${segmentIndex}`,
              state: 'output-available',
              input: { path: 'a.ts' },
              output: 'contents',
            },
          ],
  }))
  return {
    _id: `m${time}`,
    _creationTime: time,
    position: String(time).padStart(2, '0'),
    sessionId: 'pagination',
    role: 'assistant',
    sender: { type: 'agent', id: `agent${time}` },
    status: 'done',
    selectedVersion: 1,
    versionCount: 1,
    segments: loaded,
    sizeBytes: segments * unit,
    hasOlderSegments: false,
    hasNewerSegments: false,
  } as WindowMessage
}

const history = Array.from({ length: 14 }, (_, time) => message(time))
const clampedHistory = clampedWindow(
  message,
  new URLSearchParams(location.search).has('full'),
)
const short = message(1, middle ? 60 : persist ? 20 : 6)
if (replies) {
  for (const segmentIndex of [1, 4]) {
    short.segments[segmentIndex].parts = [
      { type: 'text', text: `Earlier text in segment ${segmentIndex}` },
      { type: 'step-start' },
      { type: 'text', text: `Quoted text in segment ${segmentIndex}` },
    ]
  }
}
if (withText) {
  short.segments[middle ? 40 : persist ? 14 : 4].parts = [
    { type: 'text', text: 'Original visible text before loading' },
  ]
}
if (middle) {
  short.segments[45].parts = [{ type: 'text', text: 'Tall retained message' }]
}
const groupedHistory = [message(0), message(1)].map((message) => ({
  ...message,
  sender: { type: 'agent' as const, id: 'same-agent' as Id<'agents'> },
  sizeBytes: 2 * unit,
  segments: [
    {
      segmentIndex: 0,
      sizeBytes: 2 * unit,
      parts: [
        {
          type: 'text',
          text:
            message._creationTime === 0
              ? 'Older visible message'
              : 'Original visible text before loading',
        },
      ],
    },
  ],
}))

const source = messageWindowClient((args) =>
  readMessageWindow(
    clamped
      ? clampedHistory
      : grouped
        ? groupedHistory
        : long
          ? history
          : [short],
    args,
  ),
)

function Row({ row, store }: { row: MessageRow; store: MessageStore }) {
  const message = store.getMessage(row.messageId)!
  const highlightRef = useMessageHighlightRef(
    highlightTargetForRow(message.id, row),
  )
  if (row.kind === 'work') {
    return (
      <button
        className="h-12"
        data-work-anchor={row.work.toolCallIds[0]}
        onClick={() => workExpansion.setOpen(row.work.id, true)}
      >
        Read {row.work.toolCallIds.length} files
      </button>
    )
  }
  if (row.kind === 'header') return <p className="h-8">Agent {row.messageId}</p>
  if (row.kind !== 'group') return null
  const group = segmentGroupsFor(
    message,
    store.getMessageMetadata(row.messageId),
  ).find((slice) => slice.segmentIndex === row.segmentIndex)!.groups[
    row.groupIndex
  ]
  return (
    <article
      ref={highlightRef}
      style={{
        height: clamped
          ? Number(row.messageId.slice(1)) < 8
            ? 1000
            : 140
          : middle && row.segmentIndex === 45
            ? 2000
            : 96,
      }}
    >
      {group.type === 'single' && group.part.type === 'text'
        ? group.part.text
        : 'Expanded tool'}
    </article>
  )
}

function Transcript({
  window,
  store,
}: {
  window: MessageWindow
  store: MessageStore
}) {
  const rawRows = useSyncExternalStore(store.subscribe, store.getRows)
  const open = useSyncExternalStore(
    workExpansion.subscribe,
    workExpansion.getSnapshot,
  )
  const rows = useMemo(
    () =>
      projectWorkRows(rawRows, {
        open,
        jobs: [],
        getMessage: store.getMessage,
        getMetadata: store.getMessageMetadata,
      }),
    [rawRows, open, store],
  )
  const scroller = useScroller({ mode: 'window' })
  const [revealed, setRevealed] = useState(false)
  const markRevealed = useCallback(() => setRevealed(true), [])
  const { scrollRef, sentinelRef, setReady, holdPosition } = scroller
  const rowsRef = useRef(rows)
  const virtuaRef = useRef<WindowVirtualizerHandle>(null)
  const metaRef = useRef(window.meta)
  const docScrollRef = useRef<HTMLElement | null>(null)
  useLayoutEffect(() => {
    rowsRef.current = rows
    docScrollRef.current = document.documentElement
  }, [rows])
  const deps: ScrollDeps = {
    scroller,
    rowsRef,
    virtuaRef,
    metaRef,
    docScrollRef,
    topPadding: 16,
  }
  const slide = useWindowSlide(deps, {
    ...window.controls,
    sessionId: 'pagination',
    rows,
    store,
    meta: window.meta,
  })
  const { scrollByPage } = usePageScroll(deps, slide)
  const { followToTop } = useFollowEdges(deps, {
    ...window.controls,
    status: 'ready',
    isAtLiveTail: window.meta.isAtLiveTail,
    rows,
    setFollowOverride: () => {},
  })
  const { requestScrollToMessage } = useSeek(deps, {
    rows,
    messageStore: store,
    unavailableSeek: window.meta.unavailableSeek,
    anchorAround: window.controls.anchorAround,
  })
  const { capture, restore, restorePosition } = useScrollPersistence(deps, {
    sessionId: persist || replies ? 'pagination' : undefined,
    messageStore: store,
    isAtBottom: false,
    requestScrollToMessage,
    followToBottom: window.controls.returnToLatest,
    onRestoreSettled: markRevealed,
    isPositioning: slide.isPositioning,
  })
  const restoreOrReveal = useCallback(() => {
    if (!restore()) {
      holdPosition()
      markRevealed()
    }
    return true
  }, [restore, holdPosition, markRevealed])
  useInitialPosition(deps, {
    isLoading: (!persist && !replies) || window.meta.isLoadingFirstPage,
    rowCount: rows.length,
    restoreScroll: restoreOrReveal,
    markRevealed,
  })
  useLayoutEffect(() => {
    const { isLoadingOlder, isLoadingNewer } = slide
    metaRef.current = { ...window.meta, isLoadingOlder, isLoadingNewer }
    scroller.setShiftInProgress(isLoadingOlder || isLoadingNewer)
  })
  useEffect(() => {
    if (persist || replies) return
    setReady(true)
    holdPosition()
    return trackHeightSettle(() => {}, document.documentElement, markRevealed)
  }, [setReady, holdPosition, markRevealed])
  const messageListRef = useRef<TranscriptHandle>(null)
  useImperativeHandle(messageListRef, () => ({
    capturePosition: capture,
    restoreHistoryPosition: (position, signal) =>
      restorePosition(position, 'navigate', signal),
    requestScrollToMessage,
    followToBottom: window.controls.returnToLatest,
  }))
  return (
    <>
      <nav className="bg-background fixed inset-x-0 top-0 z-30 h-16">
        Pagination fixture
      </nav>
      <main
        ref={scrollRef as React.RefObject<HTMLDivElement | null>}
        className="mx-auto w-full max-w-xl pt-16"
        style={{ paddingBottom: clamped ? 200 : undefined }}
        data-pagination-loading={slide.isLoadingOlder}
        data-newer-loading={slide.isLoadingNewer}
        data-window-positioning={slide.isPositioning}
        data-position-ready={revealed}
        data-window-requests={
          source.calls.filter(
            (args) => !args.range || args.limit === MESSAGE_PAGE_MAX_ROWS,
          ).length
        }
        onKeyDown={(event) => {
          if (event.key === 'PageUp' || event.key === 'PageDown') {
            event.preventDefault()
            scrollByPage(event.key === 'PageUp' ? -1 : 1)
          }
          if (event.key === 'Home') {
            event.preventDefault()
            followToTop()
          }
        }}
      >
        <MessageListContent
          revealed={revealed}
          isEmpty={false}
          showLoadingIndicator={false}
          overlayInset={{ top: 0, bottom: 0 }}
          messages={{
            rows,
            hasHeaderContainer: true,
            topPaddingStyle: {},
            hasMore: window.meta.canLoadOlder,
            hasNewer: window.meta.canLoadNewer,
            isLoadingOlder: slide.isLoadingOlder,
            isLoadingNewer: slide.isLoadingNewer,
            shiftItems: false,
            scrollAnchors: slide.anchors,
            onLoadMore: slide.loadOlder,
            onLoadNewer: slide.loadNewer,
            virtuaRef,
            renderRow: (row) => <Row row={row} store={store} />,
          }}
        />
        <div
          ref={sentinelRef}
          className={middle || clamped || pagingNewer ? 'h-20' : 'h-screen'}
        />
      </main>
      {replies && (
        <aside className="bg-background fixed right-4 bottom-4 z-40 w-72">
          <MessageSeekProvider
            messageListRef={messageListRef}
            sessionId="pagination"
          >
            {[1, 4].map((segmentIndex) => (
              <MessageReplyReferences
                key={segmentIndex}
                messageId={`reply-${segmentIndex}`}
                quotes={[{
                  target: {
                    id: short._id,
                    creationTime: short._creationTime,
                    part: { segmentIndex, partIndex: 2 },
                  },
                  sender: short.sender,
                  senderName: short.senderName ?? null,
                  text: `Quoted text in segment ${segmentIndex}`,
                }]}
              />
            ))}
          </MessageSeekProvider>
        </aside>
      )}
    </>
  )
}

function WindowFixture() {
  const window = useMessageWindow('pagination' as Id<'sessions'>)
  const [store] = useState(createMessageStore)
  const converted = useMemo(
    () => convertMessages(window.messages),
    [window.messages],
  )
  useEffect(() => {
    if (!new URLSearchParams(location.search).has('slow')) return
    source.defer()
    globalThis.addEventListener('resolve-pagination', source.resolve)
    globalThis.addEventListener('resolve-pagination-page', source.resolveNext)
    return () => {
      globalThis.removeEventListener('resolve-pagination', source.resolve)
      globalThis.removeEventListener(
        'resolve-pagination-page',
        source.resolveNext,
      )
    }
  }, [])
  useEffect(() => {
    const anchor = () =>
      window.controls.anchorAround({
        _id: pagingNewer ? 'm2' : 'm1',
        segmentIndex: pagingNewer ? 0 : 4,
      })
    globalThis.addEventListener('anchor-pagination', anchor)
    return () => {
      globalThis.removeEventListener('anchor-pagination', anchor)
    }
  }, [window.controls])
  useLayoutEffect(() => {
    store.sync({
      results: converted.messages,
      messageMetaByMessage: converted.byId,
      partMetaByMessage: converted.partMetaById,
      controls: window.controls,
      meta: window.meta,
      groupBySender: grouped || clamped,
    })
  }, [window, store, converted])
  const transcript = <Transcript window={window} store={store} />
  return replies ? (
    <MessageHighlightProvider>{transcript}</MessageHighlightProvider>
  ) : (
    transcript
  )
}

/** Exercises bounded queries, production row projection, pagination, and scroll restoration. */
export function MessagePaginationFixture() {
  return (
    <ConvexProvider client={source.client}>
      <WindowFixture />
    </ConvexProvider>
  )
}
