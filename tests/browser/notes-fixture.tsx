import { ChatSession } from '@/components/chat/chat-session'
import { ChatSessionView } from '@/components/chat/chat-session-view'
import { AppearanceSettings } from '@/components/chat/entities/user/appearance-settings'
import { settingsFormSchema } from '@/components/chat/entities/user/settings-schema'
import { defaultSettingsValues } from '@/components/chat/entities/user/user-settings-values'
import { DeleteConfirmationProvider } from '@/components/chat/messages/context-menu/delete-confirmations'
import { HiddenChip } from '@/components/chat/messages/hidden-chip'
import { MessageHighlightProvider } from '@/components/chat/messages/message-highlight-context'
import type { ScrollDeps } from '@/components/chat/messages/message-list/deps'
import { MessageListContent } from '@/components/chat/messages/message-list/message-list-content'
import { MessageListContext } from '@/components/chat/messages/message-list/message-list-context'
import { MessageRowView } from '@/components/chat/messages/message-row-view'
import { MessageSeekProvider, type TranscriptHandle } from '@/components/chat/messages/message-seek-context'
import { NoteGroupBlock } from '@/components/chat/messages/note-group-block'
import { WorkBlock } from '@/components/chat/messages/work-block'
import { ChatSearchProvider } from '@/components/chat/search/chat-search-context'
import { SessionAgentList } from '@/components/chat/sessions/session-agent-list'
import { SessionMemberList } from '@/components/chat/sessions/session-member-list'
import { SessionPlanSection } from '@/components/chat/sessions/session-plan-section'
import { LightboxProvider } from '@/components/ui/lightbox'
import { Toaster } from '@/components/ui/sonner'
import '@/globals.css'
import { AttachmentUrlProvider } from '@/hooks/chat/attachment-urls'
import { AvatarUrlProvider } from '@/hooks/chat/avatars'
import { useScrollPersistence } from '@/hooks/chat/message-list/scroll-persistence'
import { useSeek } from '@/hooks/chat/message-list/seek'
import { ChatMessagesProvider, useChatMessage, useMessageRows, useMessageStore, useWindowControls } from '@/hooks/chat/messages'
import { useSendMessage } from '@/hooks/chat/send'
import { useSettings } from '@/hooks/chat/settings'
import { StreamStoreProvider, useChatStatus } from '@/hooks/chat/stream'
import { useUserSettingsPersistence } from '@/hooks/chat/user-settings-persistence'
import { useWorkspaceFileIndex } from '@/hooks/chat/workspace'
import { useScroller } from '@/hooks/scroller'
import { useTheme } from '@/hooks/theme'
import type { MessageRow } from '@/lib/chat/rows'
import { ConvexQueryCacheProvider } from 'convex-helpers/react/cache'
import { ConvexProvider } from 'convex/react'
import { useEffect, useImperativeHandle, useLayoutEffect, useRef, useState } from 'react'
import { useForm } from 'react-hook-form'
import type { WindowVirtualizerHandle } from 'virtua'

import { appendNote, appendWaitingShellOutput, appendWorkDetail, finishShellInput, isNoteRow, notesClient, publishSubmittedShellOutput, stopContinuation, waitForShellInput } from './notes-client'

const noop = () => {}
const TOP_PADDING = 16
const groupedWork = new URLSearchParams(location.search).has('groupedWork')
const groupedReply = new URLSearchParams(location.search).has('groupedReply')
const tailWork = new URLSearchParams(location.search).has('tailWork')
const shellReports = new URLSearchParams(location.search).has('shellReports')
const fileChanges = new URLSearchParams(location.search).has('fileChanges')
const todoWork = new URLSearchParams(location.search).has('todoWork')
const longShell = new URLSearchParams(location.search).has('longShell')
const compaction = new URLSearchParams(location.search).has('compaction')
const thinkingWork = new URLSearchParams(location.search).has('thinkingWork')
const composerParams = new URLSearchParams(location.search)
const largeWork = Number(composerParams.get('largeWork') ?? 0)
const backgrounds = composerParams.has('backgrounds')
const showComposer = backgrounds
  || composerParams.has('footerScroll')
  || composerParams.has('shellComposer')
  || composerParams.has('composer')
  || composerParams.has('liveAuthors')

function NoteRow({ row }: { row: MessageRow }) {
  const { message, messageMeta } = useChatMessage(row.messageId)
  if (row.kind === 'note-group') return <NoteGroupBlock row={row} />
  if (!message) return null
  if (row.kind === 'work') {
    return <WorkBlock row={row} message={message} record={messageMeta} />
  }
  if (row.kind !== 'hidden') return null
  return (
    <HiddenChip
      message={message}
      record={messageMeta}
      placement={row.placement}
    />
  )
}

function Transcript() {
  const [groupSettled, setGroupSettled] = useState(false)
  const rows = useMessageRows()
  const store = useMessageStore()
  const { anchorAround } = useWindowControls()
  const scroller = useScroller({ mode: 'window', bottomInset: 80 })
  const { scrollRef, sentinelRef, setReady, holdPosition } = scroller
  const rowsRef = useRef(rows)
  const virtuaRef = useRef<WindowVirtualizerHandle>(null)
  const docScrollRef = useRef<HTMLElement | null>(null)
  const metaRef = useRef(store.getWindowMetadata())
  useLayoutEffect(() => {
    rowsRef.current = rows
    docScrollRef.current = document.documentElement
    metaRef.current = store.getWindowMetadata()
  }, [rows, store])
  const deps: ScrollDeps = {
    scroller,
    rowsRef,
    virtuaRef,
    docScrollRef,
    metaRef,
    topPadding: TOP_PADDING,
  }
  const { requestScrollToMessage } = useSeek(deps, {
    rows,
    messageStore: store,
    anchorAround,
  })
  const { capture, restore, restorePosition } = useScrollPersistence(deps, {
    sessionId: 'notes',
    messageStore: store,
    isAtBottom: false,
    requestScrollToMessage,
    followToBottom: noop,
    onRestoreSettled: noop,
  })
  useEffect(() => {
    setReady(true)
  }, [setReady])
  useEffect(() => {
    restore()
  }, [restore])

  const messageListRef = useRef<TranscriptHandle>(null)
  useImperativeHandle(messageListRef, () => ({
    capturePosition: capture,
    restoreHistoryPosition: (position, signal) =>
      restorePosition(position, 'navigate', signal),
    requestScrollToMessage,
    followToBottom: noop,
  }))

  const transcript = (
    <MessageListContext
      value={{
        scrollRef: docScrollRef,
        scrollCoordinator: scroller.coordinator,
        onLayoutChange: scroller.holdLayoutPosition,
        onRowsMeasured: scroller.syncLayoutPosition,
        trackPendingLayout: scroller.coordinator.trackPendingLayout,
        releaseFollow: holdPosition,
        resumeFollow: noop,
        bottomPadding: 80,
        topPadding: TOP_PADDING,
      }}
    >
      <nav className='bg-background fixed inset-x-0 top-0 z-30 flex h-14 items-center gap-2 px-2 text-xs'>
        {longShell && (
          <>
            <button onClick={waitForShellInput}>Wait for terminal input</button>
            <button onClick={finishShellInput}>Finish terminal input</button>
            <button onClick={appendWaitingShellOutput}>
              Append terminal output
            </button>
          </>
        )}
        {shellReports && (
          <button onClick={() => requestScrollToMessage('shell2', 2)}>
            Seek report
          </button>
        )}
        {largeWork > 0 && (
          <>
            <button
              onClick={() =>
                requestScrollToMessage('work', 1, 0, {
                  toolCallId: composerParams.has('shellWork')
                    ? `shell-work-${largeWork - 1}`
                    : `large-work-${largeWork - 2}`,
                })}
            >
              Seek last work detail
            </button>
            <button onClick={appendWorkDetail}>Append work detail</button>
          </>
        )}
        <button
          data-seek-settled={groupSettled}
          onClick={() => {
            setGroupSettled(false)
            requestScrollToMessage('mcp', 40, undefined, {
              kind: 'restore',
              rowKey: 'notes:mcp',
              onSettled: () => setGroupSettled(true),
            })
          }}
        >
          Group
        </button>
        <button onClick={() => requestScrollToMessage('workspace', 41)}>
          Seek workspace
        </button>
        <button onClick={() => requestScrollToMessage('mcp', 40)}>
          Seek first
        </button>
        <button onClick={appendNote}>Append</button>
        <button onClick={() => requestScrollToMessage('before0', 0)}>
          Top
        </button>
      </nav>
      <main
        ref={scrollRef as React.RefObject<HTMLDivElement | null>}
        className='mx-auto w-full max-w-xl px-4 pb-24 sm:px-3'
      >
        <MessageListContent
          revealed
          isEmpty={false}
          overlayInset={{ top: 0, bottom: 0 }}
          messages={{
            rows,
            hasHeaderContainer: false,
            topPaddingStyle: {
              paddingTop: `calc(var(--spacing)*${TOP_PADDING})`,
            },
            hasMore: false,
            hasNewer: false,
            shiftItems: false,
            onLoadMore: () => {},
            onLoadNewer: () => {},
            virtuaRef,
            renderRow: (row) =>
              groupedWork
                || groupedReply
                || tailWork
                || shellReports
                || fileChanges
                || todoWork
                || compaction
                || largeWork > 0
                || composerParams.has('builtinWork')
                || composerParams.has('mixedWork')
                || composerParams.has('bufferedWork')
                || thinkingWork
                ? <MessageRowView row={row} />
                : isNoteRow(row) || row.kind === 'work'
                ? <NoteRow row={row} />
                : <article className='h-24'>{row.messageId}</article>,
          }}
        />
        <div ref={sentinelRef} />
      </main>
    </MessageListContext>
  )

  return (
    <MessageHighlightProvider>
      <MessageSeekProvider messageListRef={messageListRef} sessionId='notes'>
        {transcript}
      </MessageSeekProvider>
    </MessageHighlightProvider>
  )
}

function BackgroundSettings() {
  const settings = useSettings()
  useTheme(null, 'you', 'system')
  const defaultValues = settingsFormSchema.parse(defaultSettingsValues())
  const form = useForm({
    defaultValues,
    values: {
      ...defaultValues,
      messageBackgrounds: settings?.messageBackgrounds
        ?? defaultValues.messageBackgrounds,
    },
  })
  const persist = useUserSettingsPersistence({
    pendingAvatar: null,
    avatarCleared: false,
    setPendingAvatar: noop,
    setAvatarCleared: noop,
    form,
    draft: { clear: noop },
  })
  return (
    <details className='bg-background fixed top-0 right-0 z-40'>
      <summary>Appearance</summary>
      <form
        onSubmit={form.handleSubmit(persist)}
        className='max-h-[70vh] overflow-y-auto'
      >
        <AppearanceSettings control={form.control} setValue={form.setValue} />
        <button type='submit'>Save appearance</button>
      </form>
    </details>
  )
}

function Composer() {
  useEffect(() => {
    window.addEventListener(
      'publish-submitted-shell-output',
      publishSubmittedShellOutput,
    )
    return () =>
      window.removeEventListener(
        'publish-submitted-shell-output',
        publishSubmittedShellOutput,
      )
  }, [])

  return (
    <ChatSessionView
      dockWidth='min(95%, 800px)'
      topPadding={16}
      status={useChatStatus()}
      error={null}
      onSubmit={useSendMessage()}
      onStop={composerParams.has('continuation') ? stopContinuation : noop}
      onRunCommand={async () => {}}
      onContinueAgent={noop}
      hasActiveAgent={false}
      onDeleteError={console.error}
      onDismissError={noop}
      fileIndex={useWorkspaceFileIndex(undefined, false)}
    />
  )
}

/** Uses production note rendering, row projection, virtualization, and seeking. */
export function NotesFixture() {
  return (
    <LightboxProvider>
      <NotesSession />
    </LightboxProvider>
  )
}

function NotesSession() {
  return (
    <ConvexProvider client={notesClient}>
      {composerParams.has('rejectQuoteRemoval') && <Toaster />}
      {composerParams.has('liveAuthors') && <AvatarUrlProvider />}
      {composerParams.has('attachmentActions') && <AttachmentUrlProvider />}
      {composerParams.has('liveAuthors') && (
        <div className='fixed top-0 left-0 z-40 w-56'>
          <SessionAgentList />
          <SessionMemberList />
        </div>
      )}
      <ConvexQueryCacheProvider>
        {backgrounds && <BackgroundSettings />}
        {composerParams.has('plan')
          ? <SessionPlanSection />
          : composerParams.has('contextReset')
              || composerParams.has('editHistory')
              || composerParams.has('keyboardEdit')
              || composerParams.has('activeAgent')
              || composerParams.has('holdMessageDeletion')
              || composerParams.has('holdAttachmentDeletion')
              || composerParams.has('replyQuoteEditing')
          ? (
            <ChatSearchProvider>
              <ChatSession
                sessionId='notes'
                pendingMessage={null}
                onPendingStarted={noop}
              />
            </ChatSearchProvider>
          )
          : (
            <ChatMessagesProvider>
              <StreamStoreProvider>
                {showComposer
                  ? (
                    <ChatSearchProvider>
                      <Composer />
                    </ChatSearchProvider>
                  )
                  : (
                    <DeleteConfirmationProvider onError={console.error}>
                      <Transcript />
                    </DeleteConfirmationProvider>
                  )}
              </StreamStoreProvider>
            </ChatMessagesProvider>
          )}
      </ConvexQueryCacheProvider>
    </ConvexProvider>
  )
}
