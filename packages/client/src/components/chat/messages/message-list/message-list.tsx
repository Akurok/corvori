import { useAccountId } from '@/hooks/account-scope'
import { useScrollMode } from '@/hooks/chat'
import { useActiveSession, useActiveSessionId, useActiveSessionStatus, useChatStatus, useMessageIds, useMessageRows, useMessageStore, useRunningShellSender, useStreamInvokedBy, useStreamProcessingMessageId, useUserProfile, useWindowControls, useWindowMetadata } from '@/hooks/chat'
import { useFollowEdges } from '@/hooks/chat/message-list/follow-edges'
import { useInitialPosition } from '@/hooks/chat/message-list/initial-position'
import { useMessageReveal } from '@/hooks/chat/message-list/message-reveal'
import { usePageScroll } from '@/hooks/chat/message-list/page-scroll'
import { type ScrollSnapshot, useScrollPersistence } from '@/hooks/chat/message-list/scroll-persistence'
import { useSeek } from '@/hooks/chat/message-list/seek'
import { useConditionalFollow, useConditionalScroll } from '@/hooks/chat/message-list/stream-reveal'
import { useVersionCrossfade } from '@/hooks/chat/message-list/version-crossfade'
import { useVersionHold } from '@/hooks/chat/message-list/version-hold'
import { useWindowSlide } from '@/hooks/chat/message-list/window-slide'
import { getNavPaddingPx } from '@/hooks/nav-padding'
import { useScroller } from '@/hooks/scroller'
import { hasMessageTarget } from '@/lib/chat/message-path'
import { findPartRow, type MessageRow, omitReplyRow } from '@/lib/chat/rows'
import { getSavedScroll } from '@/lib/chat/scroll-position-store'
import { isOngoingStream } from '@/lib/chat/stream'
import { startTransition, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { WindowVirtualizerHandle } from 'virtua'

import { PendingAgentRow } from '../../chat-countdowns'
import { ChatScrollArea } from '../../chat-scroll-area'
import { useMessageEdit } from '../editor/message-edit-context'
import { MessageRowView } from '../message-row-view'
import type { ScrollDeps, WindowMeta } from './deps'
import { MessageListContent } from './message-list-content'
import { MessageListContext } from './message-list-context'
import { type MessageListHandle, useMessageListHandle } from './message-list-handle'

export type { MessageListHandle } from './message-list-handle'

/** Failsafe in case a scroll restore never settles. */
const REVEAL_TIMEOUT_MS = 5000

export type MessageListProps = Omit<React.ComponentProps<'div'>, 'ref'> & {
  ref?: React.Ref<MessageListHandle>
  innerStyle?: React.CSSProperties
  showBackgrounds: boolean
  topPadding?: number
  bottomPadding?: number
  /** Extra dock padding that should be ignored for sticky bottom state. */
  extraBottomInset?: number
  header?: React.ReactNode
  isAtBottom?: boolean
  onScrollChange?: (
    event?: Event,
    autoScrolling?: boolean,
    extraBottomInset?: number,
  ) => void
  onScrollSettle?: () => void
  onInitialPositionSettled?: () => void
  onTranscriptNavigate?: () => void
  shellFocusBlocked?: boolean
  restoreComposerFocus?: (input: HTMLElement) => void
}

export function MessageList({
  ref,
  className,
  innerStyle,
  showBackgrounds,
  topPadding,
  bottomPadding,
  extraBottomInset,
  header,
  isAtBottom,
  onScrollChange,
  onScrollSettle,
  onInitialPositionSettled,
  onTranscriptNavigate,
  shellFocusBlocked,
  restoreComposerFocus,
  ...rest
}: MessageListProps) {
  const messageIds = useMessageIds()
  const messageRows = useMessageRows()
  const edit = useMessageEdit()
  const editingId = edit?.editingMessageId ?? null
  const editingAddress = edit?.editingAddress ?? undefined
  const replyQuoteRemoved = edit?.replyQuoteRemoved
  const rows = useMemo(() => {
    if (!editingId || !replyQuoteRemoved) return messageRows
    return omitReplyRow(messageRows, editingId)
  }, [editingId, messageRows, replyQuoteRemoved])
  const messageStore = useMessageStore()
  const editingRowIndex = useMemo(() => {
    if (!editingId) return -1
    const message = messageStore.getMessage(editingId)
    if (!message) return -1
    const record = messageStore.getMessageMetadata(editingId)
    const row = findPartRow(rows, message, record, editingAddress)
    return row ? rows.indexOf(row) : -1
  }, [editingAddress, editingId, rows, messageStore])
  const profile = useUserProfile()
  const status = useChatStatus()
  const invokedBy = useStreamInvokedBy()
  const processingMessageId = useStreamProcessingMessageId()

  const windowMeta = useWindowMetadata()
  const {
    isLoadingFirstPage,
    canLoadOlder,
    canLoadNewer,
    isAtLiveTail,
  } = windowMeta // prettier-ignore

  const {
    extendOlder,
    extendNewer,
    returnToLatest,
    returnToOldest,
    anchorAround,
  } = useWindowControls() // prettier-ignore

  const shellSender = useRunningShellSender()
  const activityMessageId = processingMessageId
    ?? (shellSender !== null ? messageIds.at(-1) : null)
  const visibleActivityMessageId =
    activityMessageId && messageIds.includes(activityMessageId)
      ? activityMessageId
      : null

  const isLocalActivity = (!!invokedBy && invokedBy === profile?._id)
    || (!!shellSender && shellSender === profile?._id)

  // Whether the stream is happening earlier in the history
  const isMidListStream = useMemo(() => {
    if (!processingMessageId) return false
    const index = messageIds.indexOf(processingMessageId)
    return index >= 0 && index < messageIds.length - 1
  }, [processingMessageId, messageIds])

  const sessionStatus = useActiveSessionStatus()
  const isLoading = sessionStatus === 'loading' || isLoadingFirstPage
  const isEmpty = !isLoading && messageIds.length === 0 && status === 'ready'

  // The list stays hidden behind the loading phase until its initial scroll
  // position has settled
  const [revealed, setRevealed] = useState(false)
  const revealedRef = useRef(false)
  const markRevealed = useCallback(() => {
    if (revealedRef.current) return
    revealedRef.current = true
    setRevealed(true)
    onInitialPositionSettled?.()
  }, [onInitialPositionSettled])

  // Yield one paint frame before mounting rows so session switches clear the
  // prior transcript immediately and render rows in an interruptible transition.
  const [contentReady, setContentReady] = useState(false)
  useEffect(() => {
    let cancelled = false
    let timer: number | undefined
    const frame = requestAnimationFrame(() => {
      timer = window.setTimeout(() => {
        if (!cancelled) startTransition(() => setContentReady(true))
      }, 0)
    })
    return () => {
      cancelled = true
      cancelAnimationFrame(frame)
      if (timer !== undefined) window.clearTimeout(timer)
    }
  }, [])

  const scrollMode = useScrollMode()
  // Allow overriding scroll mode to follow the stream on demand
  const [followOverride, setFollowOverride] = useState(false)

  // Sub-agent sessions open with autoscrolling enabled
  const userId = useAccountId()
  const activeSessionId = useActiveSessionId()
  const activeSession = useActiveSession()
  const sessionId = activeSession?._id ?? activeSessionId ?? undefined
  const initialAlignBottom = useMemo(() => {
    if (
      typeof window !== 'undefined'
      && hasMessageTarget(new URLSearchParams(window.location.search))
    ) {
      return false
    }
    const saved = sessionId ? getSavedScroll(userId, sessionId) : undefined
    return !saved || saved.following
  }, [sessionId, userId])
  const isSubagentSession = !!activeSession?.parent
  const [subagentFollowReleased, setSubagentFollowReleased] = useState(false)
  const streamOngoing = isOngoingStream(status)
  const subagentFollow = isSubagentSession && !subagentFollowReleased
    && streamOngoing

  const autoScroll = scrollMode === 'follow' || followOverride || subagentFollow

  const isEditing = !!editingId

  const releaseFollowOverride = useCallback(() => {
    setFollowOverride(false)
    setSubagentFollowReleased(true)
  }, [])

  const reportScroll = useCallback(
    (event?: Event, autoScrolling = false) => {
      onScrollChange?.(event, autoScrolling, extraBottomInset)
    },
    [extraBottomInset, onScrollChange],
  )
  const handlePositionChange = useCallback(
    (autoScrolling: boolean) => reportScroll(undefined, autoScrolling),
    [reportScroll],
  )

  const scroller = useScroller({
    enabled: autoScroll && !isEditing,
    editing: isEditing,
    keepFollowingOnLayout: streamOngoing,
    onSettle: onScrollSettle,
    onFollowRelease: releaseFollowOverride,
    onPositionChange: handlePositionChange,
    bottomInset: bottomPadding ?? 0,
    mode: 'window',
  })
  const {
    coordinator,
    scrollRef,
    sentinelRef,
    lockScroll,
    unlockScroll,
    setShiftInProgress,
    holdPosition,
    holdLayoutPosition,
    syncLayoutPosition,
    scrollUntilCondition,
    isAutoScrolling,
  } = scroller

  useLayoutEffect(() => {
    coordinator.resumeFollow()
    return () => coordinator.cancel()
  }, [coordinator, sessionId])

  const handleScrollChange = useCallback(
    (event?: Event) => {
      if (coordinator.kind !== 'layout') reportScroll(event, isAutoScrolling())
    },
    [coordinator, reportScroll, isAutoScrolling],
  )

  const virtuaRef = useRef<WindowVirtualizerHandle>(null)

  const docScrollRef = useRef<HTMLElement | null>(null)
  useLayoutEffect(() => {
    docScrollRef.current = document.documentElement
  }, [])

  const rowsRef = useRef(rows)
  useLayoutEffect(() => {
    rowsRef.current = rows
  }, [rows])

  const metaRef = useRef<WindowMeta>(windowMeta)

  const topPad = topPadding ?? 1
  const deps: ScrollDeps = {
    scroller,
    virtuaRef,
    rowsRef,
    metaRef,
    docScrollRef,
    topPadding: topPad,
  }

  const slide = useWindowSlide(deps, {
    extendOlder,
    extendNewer,
    sessionId,
    rows,
    store: messageStore,
    meta: windowMeta,
  })
  const { loadOlder, loadNewer, isLoadingOlder, isLoadingNewer } = slide
  useLayoutEffect(() => {
    metaRef.current = { ...windowMeta, isLoadingOlder, isLoadingNewer }
  })

  const { followToBottom, followToTop } = useFollowEdges(deps, {
    returnToLatest,
    returnToOldest,
    status,
    isAtLiveTail,
    rows,
    setFollowOverride,
  })

  const { revealSentMessage } = useMessageReveal(deps, {
    returnToLatest,
    messageIds,
    messageStore,
    profileId: profile?._id,
    isLoading,
    isAtBottom,
    isAtLiveTail,
  })

  const handleSentMessage = useCallback<MessageListHandle['revealSentMessage']>(
    (id) => {
      if (autoScroll) followToBottom()
      else revealSentMessage(id)
    },
    [autoScroll, followToBottom, revealSentMessage],
  )

  const { scrollByPage } = usePageScroll(deps, slide)

  const { revealCollapsedNote, requestScrollToMessage } = useSeek(deps, {
    anchorAround,
    rows,
    unavailableSeek: windowMeta.unavailableSeek,
    messageStore,
  })

  const {
    capture,
    restore: restoreScroll,
    restorePosition,
  } = useScrollPersistence(deps, {
    sessionId,
    messageStore,
    isAtBottom,
    requestScrollToMessage,
    followToBottom,
    onRestoreSettled: markRevealed,
    isPositioning: slide.isPositioning,
  })

  const restoreHistoryPosition = useCallback(
    (position: ScrollSnapshot, signal: AbortSignal) =>
      restorePosition(position, 'navigate', signal),
    [restorePosition],
  )

  // Keep track of the previous stream status to reset the scroll override
  const prevStatusRef = useRef(status)
  useEffect(() => {
    const prev = prevStatusRef.current
    prevStatusRef.current = status
    if (prev !== 'ready' && status === 'ready') setFollowOverride(false)
  }, [status])

  useMessageListHandle(
    ref,
    {
      followToBottom,
      followToTop,
      revealSentMessage: handleSentMessage,
      lockScroll,
      scrollByPage,
      revealCollapsedNote,
      capturePosition: capture,
      restoreHistoryPosition,
      requestScrollToMessage,
    },
    onTranscriptNavigate,
  )

  useEffect(() => {
    if (!onScrollChange) return
    window.addEventListener('scroll', handleScrollChange, { passive: true })
    window.addEventListener('resize', handleScrollChange, { passive: true })
    return () => {
      window.removeEventListener('scroll', handleScrollChange)
      window.removeEventListener('resize', handleScrollChange)
    }
  }, [onScrollChange, handleScrollChange])

  useEffect(() => {
    handleScrollChange()
  }, [messageIds, handleScrollChange])

  const isPaging = isLoadingOlder || isLoadingNewer
  const shouldRevealStream = isAtBottom === true && isAtLiveTail
    && !isMidListStream && !isPaging

  useConditionalFollow(
    visibleActivityMessageId,
    isLocalActivity && shouldRevealStream,
    unlockScroll,
  )

  useConditionalScroll({
    autoScroll,
    messageId: visibleActivityMessageId,
    shouldRevealStream,
    scrollRef,
    scrollUntilCondition,
    topPadding: topPad,
  })

  useLayoutEffect(() => {
    setShiftInProgress(isPaging || !!editingId)
  }, [isPaging, editingId, setShiftInProgress])

  const hasHeaderContainer = !!(header || canLoadOlder)

  const topPaddingStyle = useMemo(
    () => ({ paddingTop: `calc(var(--spacing)*${topPad})` }),
    [topPad],
  )

  const renderRow = useCallback(
    (row: MessageRow) => <MessageRowView key={row.key} row={row} />,
    [],
  )

  useInitialPosition(deps, {
    isLoading: isLoading || !contentReady,
    rowCount: contentReady ? rows.length : 0,
    restoreScroll,
    markRevealed,
  })

  useLayoutEffect(() => {
    if (isEmpty) markRevealed()
  }, [isEmpty, markRevealed])

  // Never leave the list hidden if a restore never settles
  useEffect(() => {
    if (isLoading || !contentReady || revealed) return
    const timer = setTimeout(markRevealed, REVEAL_TIMEOUT_MS)
    return () => clearTimeout(timer)
  }, [contentReady, isLoading, revealed, markRevealed])

  // Hold the scroll position while a turn's version is switched
  useVersionHold(deps, { messageIds, messageStore, autoScroll, status })
  // Fade the swapped content for a smoother transition
  useVersionCrossfade(messageIds, messageStore)

  const messageListCtxValue = useMemo(
    () => ({
      scrollRef: docScrollRef as React.RefObject<HTMLElement | null>,
      scrollCoordinator: coordinator,
      onLayoutChange: holdLayoutPosition,
      onRowsMeasured: syncLayoutPosition,
      releaseFollow: holdPosition,
      resumeFollow: () => unlockScroll(true),
      trackPendingLayout: coordinator.trackPendingLayout,
      shellFocusBlocked,
      restoreComposerFocus,
      bottomPadding: bottomPadding ?? 0,
      topPadding: topPad,
    }),
    [
      holdLayoutPosition,
      syncLayoutPosition,
      holdPosition,
      unlockScroll,
      coordinator,
      shellFocusBlocked,
      restoreComposerFocus,
      bottomPadding,
      topPad,
    ],
  )

  const overlayInset = useMemo(
    () => ({ top: getNavPaddingPx(topPad), bottom: bottomPadding ?? 0 }),
    [topPad, bottomPadding],
  )

  return (
    <ChatScrollArea
      data-slot='message-list'
      mode='window'
      className={className}
      scrollRef={scrollRef as React.RefObject<HTMLDivElement>}
      bottomPadding={bottomPadding}
      {...rest}
    >
      <MessageListContext.Provider value={messageListCtxValue}>
        <>
          <MessageListContent
            revealed={revealed}
            contentReady={contentReady}
            isEmpty={isEmpty}
            overlayInset={overlayInset}
            emptyStyle={innerStyle}
            messages={{
              rows,
              editingRowIndex,
              showBackgrounds,
              initialAlignBottom: initialAlignBottom && !revealed,
              hasHeaderContainer,
              innerStyle,
              topPadding,
              topPaddingStyle,
              header,
              hasMore: canLoadOlder,
              hasNewer: canLoadNewer,
              isLoadingOlder,
              isLoadingNewer,
              shiftItems: false,
              scrollAnchors: slide.anchors,
              onLoadMore: loadOlder,
              onLoadNewer: loadNewer,
              renderRow,
              virtuaRef,
            }}
          />
          {revealed && !isEmpty && (
            <div className='mx-auto' style={innerStyle}>
              <PendingAgentRow />
            </div>
          )}
          <div ref={sentinelRef} className='h-20 w-full shrink-0' />
        </>
      </MessageListContext.Provider>
    </ChatScrollArea>
  )
}
