import { useElementHeight, useKeyboardViewport } from '@/hooks'
import type { useChatStatus, useWorkspaceFileIndex } from '@/hooks/chat'
import { useActiveSession, useActiveSessionId, useAgentPrompts, useAvatarSize, useChatWidth, useIsAdmin, useLinkedAgents, useSendCooldownUntil, useSessionApprovalMode, useSessionMode, useSettings, useStreamAwaitingAnswer, useStreamAwaitingApproval, useStreamRawStatus, useTypingIndicator, useUnseenTailActivity } from '@/hooks/chat'
import { useAnswerReview } from '@/hooks/chat/answer-review'
import { useApprovalReview } from '@/hooks/chat/approval-review'
import { useComposerReveal } from '@/hooks/chat/composer-reveal'
import { useComposerReply } from '@/hooks/chat/reply-target'
import type { SubmitChatMessage } from '@/hooks/chat/send'
import { useRestoreShellFocus } from '@/hooks/chat/shell-focus'
import { useCachedQuery } from '@/hooks/convex-cache'
import { useHasElapsed } from '@/hooks/expiry'
import { useAtBottomSticky } from '@/hooks/scroll'
import type { PendingMessage } from '@/lib/chat'
import { ChatWarning } from '@/lib/chat/errors'
import { avatarVars, columnMargin, columnWidth } from '@/lib/chat/message-geometry'
import { isOngoingStream } from '@/lib/chat/stream'
import { cn } from '@/lib/utils'
import { api } from '@cv/convex/_generated/api'
import type { Id } from '@cv/convex/_generated/dataModel'
import { DEFAULT_SETTINGS } from '@cv/convex/model/defaults'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { PanelTranscript } from './messages/message-list/panel-transcript'

import { ChatAlert } from './chat-alert'
import { SlowModeLabel } from './chat-countdowns'
import { ChatDock } from './chat-dock'
import { ChatLayout } from './chat-layout'
import { ChatPrompts } from './chat-prompts'
import type { ChatToolbarProps } from './chat-toolbar'
import { ChatDockHeader, ChatToolbar } from './chat-toolbar'
import { ActivityIndicator } from './composer/activity-indicator'
import type { ComposerHandle } from './composer/chat-composer'
import { ChatComposer } from './composer/chat-composer'
import { ComposerReply } from './composer/composer-reply'
import { ComposerToolbar } from './composer/composer-toolbar'
import { DeleteConfirmationProvider } from './messages/context-menu/delete-confirmations'
import { useMessageEdit } from './messages/editor'
import { MessageHighlightProvider } from './messages/message-highlight-context'
import { MessageList, type MessageListHandle } from './messages/message-list'
import { MessageSeekProvider } from './messages/message-seek-context'
import { HistorySearchDialog, useChatSearch, useChatSearchHost } from './search'
import type { AgentItem } from './sessions/agent-combobox'
import { ChatShortcutsProvider } from './shortcuts'
import { SubagentBanner } from './subagents/subagent-banner'
import { DockWidgets } from './widgets/dock-widgets'
import { AnswerPicker } from './workspace/answer-picker'
import { PickerReviewButton } from './workspace/picker-review-button'
import { ToolApprovalPicker } from './workspace/tool-approval-picker'

const DOCK_HIDE_DISTANCE = 160

type ChatSessionViewProps = {
  panelFooter?: React.ReactNode
  dockWidth: string
  topPadding: number
  status: ReturnType<typeof useChatStatus>
  error: Error | null
  revealError?: boolean
  onSubmit: SubmitChatMessage
  onStop: () => void
  onRunCommand: (
    name: string,
    argument: string,
    silent: boolean,
  ) => Promise<void>
  onContinueAgent: () => void
  hasActiveAgent: boolean
  activeAgentName?: string
  activeAgentDisplay?: AgentItem
  onInitialPositionSettled?: () => void
  focusComposerOnMount?: boolean
  onDeleteError: (error: Error) => void
  onDismissError: () => void
  fileIndex: ReturnType<typeof useWorkspaceFileIndex>
}

export function ChatSessionView({
  panelFooter,
  dockWidth: requestedWidth,
  topPadding,
  status,
  error,
  revealError = false,
  onSubmit,
  onStop,
  onRunCommand,
  onContinueAgent,
  hasActiveAgent,
  activeAgentName,
  activeAgentDisplay,
  onInitialPositionSettled,
  focusComposerOnMount,
  onDeleteError,
  onDismissError,
  fileIndex,
}: ChatSessionViewProps) {
  const panel = panelFooter !== undefined
  const dockWidth = panel ? 'calc(100% - 1.5rem)' : requestedWidth
  const panelRef = useRef<HTMLDivElement>(null)
  const activeSessionId = useActiveSessionId() as Id<'sessions'> | null
  const session = useActiveSession()
  const sessionId = session?._id ?? activeSessionId ?? undefined
  const linkedAgents = useLinkedAgents()
  const subagentParent = session?.parent

  // Composer
  const { typingUsers, notify, clearTyping, stopTyping } = useTypingIndicator(sessionId) // prettier-ignore
  const passiveSend = session?.settings?.passiveSend ?? false
  const streamStatus = useStreamRawStatus()
  const isStopping = streamStatus === 'stopping'
  const cooldownUntil = useSendCooldownUntil()
  const cooldownElapsed = useHasElapsed(cooldownUntil)
  const sendDisabled = !!cooldownUntil && !cooldownElapsed
  const [trackedSessionId, setTrackedSessionId] = useState(sessionId)
  const [isPinned, setPinned] = useState(false)
  const [hasContent, setHasContent] = useState(false)
  const [draftReady, setDraftReady] = useState(false)
  const [initialPositionSettled, setInitialPositionSettled] = useState(false)
  if (trackedSessionId !== sessionId) {
    setTrackedSessionId(sessionId)
    if (isPinned) setPinned(false)
    if (hasContent) setHasContent(false)
    if (draftReady) setDraftReady(false)
    if (initialPositionSettled) setInitialPositionSettled(false)
  }

  // Prompt evaluation
  const evaluationStartedAt = useCachedQuery(
    api.promptEvaluations.active,
    sessionId ? { sessionId } : 'skip',
  )
  const evaluating = evaluationStartedAt != null
  const evaluationWarningElapsed = useHasElapsed(
    evaluating ? evaluationStartedAt + 5000 : undefined,
  )
  const slowEvaluation = evaluating && evaluationWarningElapsed
  const showEvaluationWarning = slowEvaluation && !revealError

  // Message editing
  const editCtx = useMessageEdit()
  const editingMessageId = editCtx?.editingMessageId ?? null
  const completedEditRevision = editCtx?.completedEditRevision ?? 0
  const isEditing = !!editingMessageId

  // Session controls
  const awaitingApproval = useStreamAwaitingApproval()
  const awaitingAnswer = useStreamAwaitingAnswer()
  const canApproveTools = useIsAdmin()
  const { mode, setMode } = useSessionMode(session, activeSessionId)
  const approval = useSessionApprovalMode()

  // Search
  const { open: openSearch } = useChatSearch()
  const { isOpen: searchOpen, close: closeSearch } = useChatSearchHost()

  // Layout
  const [alertHeight, setAlertHeight] = useState(0)
  const [widgetsRef, widgetsHeight] = useElementHeight<HTMLDivElement>()
  const keyboardViewport = useKeyboardViewport()
  const keyboardInset = keyboardViewport.bottomInset
  const chatWidth = useChatWidth()
  const avatarSize = useAvatarSize()
  const showBackgrounds = useSettings()?.messageBackgrounds
    ?? DEFAULT_SETTINGS.messageBackgrounds
  const messageStyle = useMemo(
    () =>
      ({
        width: columnWidth(chatWidth, '%'),
        '--message-column-margin': columnMargin(chatWidth),
        ...avatarVars(avatarSize),
      }) as React.CSSProperties,
    [chatWidth, avatarSize],
  )

  const hasPrompts = useAgentPrompts().messages.length > 0

  const messageListRef = useRef<MessageListHandle>(null)
  const composerRef = useRef<ComposerHandle>(null)

  const {
    isAtBottom: atWindowBottom,
    onScroll: onMessageListScroll,
    release: releaseSticky,
  } = useAtBottomSticky(
    useCallback(() => {
      messageListRef.current?.lockScroll()
    }, []),
    {
      unstickDistance: DOCK_HIDE_DISTANCE,
      suspended: !initialPositionSettled,
      bottomInset: keyboardInset,
      resetKey: sessionId,
    },
  )

  useLayoutEffect(() => {
    if (initialPositionSettled) onMessageListScroll()
  }, [initialPositionSettled, onMessageListScroll])

  useEffect(() => {
    if (initialPositionSettled) onInitialPositionSettled?.()
  }, [initialPositionSettled, onInitialPositionSettled])

  const isAtBottom = panel || atWindowBottom
  const handleInitialPositionSettled = useCallback(
    () => setInitialPositionSettled(true),
    [],
  )

  const {
    visible: keepComposerVisible,
    clear: clearComposerReveal,
    keepVisible: revealComposerForFocus,
  } = useComposerReveal(sessionId, isAtBottom)

  const reply = useComposerReply(sessionId, composerRef)
  const hasReply = reply.targets !== undefined

  const unseenActivity = useUnseenTailActivity(isAtBottom)
  const hasActivity = isOngoingStream(status) || unseenActivity
  const agentActivity = streamStatus === 'awaiting_attachments'
    ? 'waiting for attachments'
    : awaitingApproval || awaitingAnswer || streamStatus === 'awaiting_sleep'
    ? 'waiting'
    : 'working'
  const composerDocked = !isEditing && (isPinned || isAtBottom || hasContent || hasReply)

  const review = useApprovalReview({
    awaitingApproval,
    awaitingAnswer,
    canApproveTools,
    composerDocked,
    composerIdle: draftReady && !hasContent,
    reviewBlocked: isEditing || searchOpen,
  })

  const answer = useAnswerReview(session?._id, !subagentParent && awaitingAnswer)
  const canShowAnswer = !answer.hidden && !review.showApproval && !isEditing
    && !searchOpen
  const answerRequest = canShowAnswer ? answer.request : undefined
  const showInteractionPicker = review.showApproval || Boolean(answerRequest)
  const showDock = composerDocked
    || showInteractionPicker
    || (!isEditing && (keepComposerVisible || evaluating || revealError))
  const showToolbar = !isAtBottom || isEditing
  const reviewKind = answer.hidden
    ? 'answer'
    : review.showReviewButton
    ? 'approval'
    : undefined
  const inlineReview = !review.fullscreen && !isEditing ? reviewKind : undefined
  const reviewInDock = inlineReview && showDock && !showInteractionPicker

  const restoreComposerFocus = useRestoreShellFocus({
    composerRef,
    available: !isEditing && !searchOpen && !showInteractionPicker,
    dockVisible: showDock,
    revealComposer: revealComposerForFocus,
    sessionId,
  })

  function openReview() {
    if (!showDock) messageListRef.current?.followToBottom()
    if (reviewKind === 'answer') answer.reopen()
    else review.review()
  }

  function hideReview() {
    review.hide()
    requestAnimationFrame(() => composerRef.current?.focus({ preventScroll: true }))
  }

  function hideAnswer() {
    if (!isAtBottom) revealComposerForFocus()
    answer.hide()
  }

  const pendingFocusRef = useRef(false)
  const prevSearchSessionRef = useRef(sessionId)
  useEffect(() => {
    pendingFocusRef.current = false
    if (prevSearchSessionRef.current !== sessionId) {
      prevSearchSessionRef.current = sessionId
      closeSearch()
    }
  }, [sessionId, closeSearch])
  const pinToBottom = useCallback(() => {
    messageListRef.current?.followToBottom()
    if (showDock) composerRef.current?.focus({ preventScroll: true })
    else pendingFocusRef.current = true
  }, [showDock])

  useEffect(() => {
    if (showDock && pendingFocusRef.current) {
      pendingFocusRef.current = false
      composerRef.current?.focus({ preventScroll: true })
    }
  }, [showDock])

  const handledEditRevisionRef = useRef(completedEditRevision)
  // Refocus composer after editing a message
  useEffect(() => {
    if (completedEditRevision === handledEditRevisionRef.current) return
    handledEditRevisionRef.current = completedEditRevision
    if (!showDock || showInteractionPicker) return

    const frame = requestAnimationFrame(() =>
      composerRef.current?.focus({ preventScroll: true })
    )
    return () => cancelAnimationFrame(frame)
  }, [completedEditRevision, showDock, showInteractionPicker])

  const handleSubmit = useCallback(
    async (msg: PendingMessage) => {
      let finishPendingReveal: (() => boolean) | undefined
      let revealed = false
      const messageId = await onSubmit(msg, (optimisticId) => {
        finishPendingReveal = messageListRef.current?.trackPendingSend(optimisticId)
      }).finally(() => {
        revealed = finishPendingReveal?.() ?? false
      })
      clearTyping()
      if (!revealed) messageListRef.current?.revealSentMessage(messageId)
    },
    [onSubmit, clearTyping],
  )

  const handleContentChange = useCallback(
    (has: boolean, ready: boolean) => {
      setHasContent(has)
      setDraftReady(ready)
      // Emptying the composer cancels a pending heartbeat or clears the
      // indicator after a short grace window
      if (!has) stopTyping()
    },
    [stopTyping],
  )

  const handleAbort = useCallback(() => {
    onStop()
    if (showInteractionPicker) return
    if (showDock) {
      requestAnimationFrame(() => composerRef.current?.focus({ preventScroll: true }))
    } else {
      pendingFocusRef.current = true
    }
  }, [onStop, showDock, showInteractionPicker])

  const toolbar: ChatToolbarProps = useMemo(
    () => ({
      showScroll: !isAtBottom,
      activity: hasActivity,
      onScrollToBottom: pinToBottom,
      pinnable: !isEditing,
      pinned: isPinned,
      onPinChange: setPinned,
      editing: isEditing,
      onEditSave: editCtx?.onSave,
      onEditCancel: editCtx?.onCancel,
    }),
    [
      isAtBottom,
      hasActivity,
      pinToBottom,
      isEditing,
      isPinned,
      editCtx?.onSave,
      editCtx?.onCancel,
    ],
  )

  const commandAvailability = useMemo(
    () => ({
      hasActiveSession: true,
      hasActiveAgent,
    }),
    [hasActiveAgent],
  )

  const composerMode = useMemo(
    () => ({
      value: mode,
      set: setMode,
    }),
    [mode, setMode],
  )

  const composerApproval = useMemo(
    () => ({
      value: approval.mode,
      available: canApproveTools,
      toggle: approval.toggleMode,
    }),
    [approval.mode, canApproveTools, approval.toggleMode],
  )

  const typingNames = useMemo(
    () => typingUsers.map((user) => user.name),
    [typingUsers],
  )

  const reviewAction = inlineReview && (
    <PickerReviewButton
      kind={inlineReview}
      compact
      onClick={openReview}
      className='pointer-events-auto'
    />
  )

  return (
    <ChatShortcutsProvider
      messageListRef={messageListRef}
      onPinToBottom={pinToBottom}
      onAbort={handleAbort}
      scope={panel ? panelRef : undefined}
      onOpenSearch={panel ? undefined : openSearch}
    >
      <MessageHighlightProvider sessionId={sessionId ?? null}>
        <MessageSeekProvider
          messageListRef={messageListRef}
          sessionId={sessionId ?? null}
        >
          <ChatLayout
            panelRef={panel ? panelRef : undefined}
            scrollbar
            onScrollbarNavigate={clearComposerReveal}
            bottomInset={keyboardInset}
            mainContent={(bottomPadding, dockHeight) => (
              <DeleteConfirmationProvider
                key={sessionId ?? 'none'}
                onError={onDeleteError}
              >
                {panel
                  ? (
                    <PanelTranscript
                      showBackgrounds={showBackgrounds}
                      innerStyle={messageStyle}
                      editing={isEditing}
                      toolbar={<ChatToolbar {...toolbar} />}
                    >
                      {panelFooter}
                    </PanelTranscript>
                  )
                  : (
                    <MessageList
                      ref={messageListRef}
                      className='mx-auto w-full flex-1'
                      innerStyle={messageStyle}
                      showBackgrounds={showBackgrounds}
                      topPadding={topPadding}
                      bottomPadding={bottomPadding}
                      // The approval and composer reserve different amounts of space.
                      extraBottomInset={review.request ? dockHeight : 0}
                      header={hasPrompts && <ChatPrompts className='h-fit' />}
                      isAtBottom={isAtBottom}
                      onScrollChange={onMessageListScroll}
                      onScrollSettle={releaseSticky}
                      onInitialPositionSettled={handleInitialPositionSettled}
                      onTranscriptNavigate={clearComposerReveal}
                      restoreComposerFocus={restoreComposerFocus}
                      shellFocusBlocked={isEditing || searchOpen || showInteractionPicker
                        || hasContent}
                    />
                  )}
              </DeleteConfirmationProvider>
            )}
            dockHeader={(stackHeight, footerHeight) =>
              !reviewInDock && (
                <ChatDockHeader
                  dockWidth={dockWidth}
                  docked={showDock}
                  stackHeight={stackHeight}
                  footerHeight={footerHeight}
                  widgetsHeight={widgetsHeight}
                  alertHeight={alertHeight}
                  toolbar={showToolbar ? toolbar : undefined}
                  review={!showDock && reviewAction}
                />
              )}
            dockFooter={
              <div className='flex h-4 w-full min-w-0 items-center'>
                <ActivityIndicator
                  className='pl-2'
                  names={typingNames}
                  agent={isOngoingStream(status)
                    ? {
                      name: activeAgentName ?? 'Agent',
                      state: agentActivity,
                    }
                    : undefined}
                />
                <SlowModeLabel className='ml-auto shrink-0' />
              </div>
            }
            dockFooterWidth={dockWidth}
            dock={
              <ChatDock
                width={dockWidth}
                hidden={isEditing || !showDock}
                inert={isEditing}
                onAlertHeightChange={setAlertHeight}
                alert={
                  <ChatAlert
                    error={showEvaluationWarning
                      ? new ChatWarning(
                        'Prompt evaluation is taking too long...',
                        'prompt-evaluation',
                      )
                      : error}
                    dismissible={!showEvaluationWarning}
                    onDismiss={onDismissError}
                    className='mb-1.5 w-[calc(100%-var(--spacing)*8)]'
                  />
                }
              >
                <DockWidgets
                  ref={widgetsRef}
                  className={cn(showInteractionPicker && 'hidden')}
                  review={reviewInDock && reviewAction}
                  toolbar={reviewInDock
                    && showToolbar && (
                    <ChatToolbar
                      {...toolbar}
                      className='pointer-events-auto ml-auto shrink-0'
                    />
                  )}
                />
                {subagentParent && (
                  <SubagentBanner
                    parent={subagentParent}
                    title={session?.title}
                  />
                )}
                {review.showApproval && review.request && (
                  <ToolApprovalPicker
                    key={review.request.key}
                    request={review.request}
                    childApproval={review.childApproval}
                    focusOnOpen={review.focusOnOpen}
                    restoreFocusRef={composerRef}
                    onAbort={review.childApproval ? review.abortChild : handleAbort}
                    onHide={hideReview}
                    viewportHeight={keyboardViewport.height}
                    className='pointer-events-auto w-full'
                  />
                )}
                {answerRequest && (
                  <AnswerPicker
                    key={answerRequest.draftKey}
                    request={answerRequest}
                    restoreFocusRef={composerRef}
                    onAbort={handleAbort}
                    onHide={hideAnswer}
                    viewportHeight={keyboardViewport.height}
                    className='pointer-events-auto w-full'
                  />
                )}
                <ChatComposer
                  hideTokenWidget={panel}
                  onSubmit={handleSubmit}
                  allowAttachmentEmbedding={hasActiveAgent || linkedAgents.length > 0}
                  onTyping={notify}
                  onStop={onStop}
                  stopDisabled={isStopping}
                  evaluatingPrompt={evaluating}
                  onRunCommand={onRunCommand}
                  onContinueAgent={onContinueAgent}
                  canContinueAgent={hasActiveAgent && status === 'ready'}
                  commandAvailability={commandAvailability}
                  activeAgentName={activeAgentName}
                  startContent={
                    <ComposerToolbar
                      fallbackAgent={activeAgentDisplay}
                      mode={composerMode}
                      approval={composerApproval}
                    />
                  }
                  mode={composerMode}
                  onContentChange={handleContentChange}
                  notice={
                    <>
                      {reviewKind && review.fullscreen && (
                        <PickerReviewButton
                          kind={reviewKind}
                          onClick={openReview}
                          className='order-first w-full px-4 pt-1'
                        />
                      )}
                      {reply.targets && (
                        <ComposerReply
                          targets={reply.targets}
                          onCancel={reply.cancel}
                        />
                      )}
                    </>
                  }
                  status={status}
                  inputRef={composerRef}
                  focusOnMount={focusComposerOnMount ?? false}
                  fileIndex={fileIndex}
                  passiveSend={passiveSend}
                  sendDisabled={sendDisabled}
                  documentSessionId={sessionId}
                  fileDropDisabled={panel || isEditing || showInteractionPicker}
                  shellAvailable={canApproveTools}
                  draftKey={sessionId}
                  className={cn(
                    'w-full',
                    showInteractionPicker && 'hidden',
                  )}
                  inert={!showDock || showInteractionPicker}
                />
              </ChatDock>
            }
          />
          {!panel && (
            <HistorySearchDialog
              key={sessionId ?? 'none'}
              open={searchOpen}
              onClose={closeSearch}
            />
          )}
        </MessageSeekProvider>
      </MessageHighlightProvider>
    </ChatShortcutsProvider>
  )
}
