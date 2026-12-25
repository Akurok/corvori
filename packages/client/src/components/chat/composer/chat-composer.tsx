import { MessageSquareWarningIcon } from '@/components/ui/icons'
import { useAccountId } from '@/hooks/account-scope'
import { useInvertSend } from '@/hooks/chat'
import { type ComposerFileBatch, useComposerAttachments } from '@/hooks/chat/composer-attachments'
import { useComposerCloseGuard } from '@/hooks/chat/composer-close-guard'
import type { ComposerHandle } from '@/hooks/chat/composer-editor'
import { COMPOSER_FULLSCREEN_ID, useComposerEditor } from '@/hooks/chat/composer-editor'
import { useComposerMentions } from '@/hooks/chat/composer-mentions'
import { useComposerSharePaste } from '@/hooks/chat/composer-share-paste'
import { useComposerSubmission } from '@/hooks/chat/composer-submission'
import type { WorkspaceFileIndex } from '@/hooks/chat/workspace'
import { useFullscreenView } from '@/hooks/fullscreen'
import type { PendingMessage } from '@/lib/chat'
import type { CommandAvailabilityContext, CommandDefinition } from '@/lib/chat/commands'
import { commandRegistry } from '@/lib/chat/commands'
import { pasteComposerShellText, serializeComposerContent } from '@/lib/chat/composer-content'
import { getReplyTargets, setReplyTargets } from '@/lib/chat/reply-target-store'
import { isCovered } from '@/lib/focus-return'
import { toast } from '@/lib/notifications'
import { cn } from '@/lib/utils'
import { ATTACHMENT_CLIP_MAX_BYTES, isAttachmentClip } from '@cv/core/attachment-embedding'
import { shouldAttachTextPaste } from '@cv/core/attachments'
import { truncate } from '@cv/core/utils/strings'
import type { Slice } from '@tiptap/pm/model'
import type { Editor } from '@tiptap/react'
import type { ChatStatus } from 'ai'
import { lazy, Suspense, useEffect, useRef, useState } from 'react'

import type { DropZoneHandle, InputGroupProps } from '../../ui'
import { DropZone, FileStrip, FullscreenEditor, fullscreenFill, fullscreenGrow, InputGroup } from '../../ui'
import { useChatShortcuts } from '../shortcuts'
import { TokenWidget } from '../widgets/token-widget'
import { FileMentionPicker } from '../workspace'
import { AttachmentEmbeddingDialog } from './attachment-embedding-dialog'
import { CommandPicker } from './command-picker'
import { ComposerFileDrop } from './composer-file-drop'
import { ComposerLayoutProvider, useMeasuredComposerLayout } from './composer-layout'
import { ComposerSendFailure } from './composer-send-failure'
import type { ComposerToolbarMode } from './composer-toolbar'
import { ComposerActions } from './composer-toolbar'
import { SendButton } from './send-button'

export type { ComposerHandle } from '@/hooks/chat/composer-editor'

const ComposerEditor = lazy(() =>
  import('./composer-editor').then((module) => ({
    default: module.ComposerEditor,
  }))
)

/** Keeps the slash hint intact when the agent name is long. */
const PLACEHOLDER_NAME_MAX = 24

type AttachmentChoice = {
  draftKey?: string
  submit: (embed: boolean) => void
}

export type ChatComposerProps = Omit<InputGroupProps, 'onSubmit'> & {
  onSubmit: (message: PendingMessage) => void | Promise<void>
  onStop?: () => void
  stopDisabled?: boolean
  evaluatingPrompt?: boolean
  onRunCommand?: (name: string, argument: string, silent: boolean) => void
  onContinueAgent?: () => void
  canContinueAgent?: boolean
  commandAvailability?: CommandAvailabilityContext
  status?: ChatStatus
  hideTokenWidget?: boolean
  /** Name of the active agent, used for the composer placeholder. */
  activeAgentName?: string
  /** Optional content rendered in the action bar, left of the attach button. */
  startContent?: React.ReactNode
  /** Notice above the editor that also follows it into fullscreen. */
  notice?: React.ReactNode
  /** Session mode exposed through the attach menu. */
  mode?: ComposerToolbarMode
  onContentChange?: (hasContent: boolean, draftReady: boolean) => void
  /** Fired on content change while the composer has text. */
  onTyping?: () => void
  /** Imperative handle for focusing the composer. */
  inputRef?: React.Ref<ComposerHandle>
  focusOnMount?: boolean
  documentSessionId?: string
  /** Workspace file index enabling `@path/to/file` mention autocomplete. */
  fileIndex?: WorkspaceFileIndex
  /** Whether agent invocation should be non-automatic. */
  passiveSend?: boolean
  /** Whether sending messages should be disabled. */
  sendDisabled?: boolean
  /** Whether another interaction temporarily owns the chat surface. */
  fileDropDisabled?: boolean
  /** Whether this conversation has an agent participant. */
  allowAttachmentEmbedding?: boolean
  /** Whether the sender may run shell commands. */
  shellAvailable?: boolean
  /**
   * Draft key: a session id, or `NO_SESSION_DRAFT_KEY` outside of a session.
   * Omit to disable persistence.
   */
  draftKey?: string
  restoreFailedDraft?: boolean
}

export function ChatComposer({
  onSubmit,
  onStop,
  stopDisabled = false,
  evaluatingPrompt = false,
  onRunCommand,
  onContinueAgent,
  canContinueAgent = false,
  commandAvailability,
  status,
  hideTokenWidget,
  activeAgentName,
  startContent,
  notice,
  mode,
  onContentChange,
  onTyping,
  inputRef,
  documentSessionId,
  focusOnMount = true,
  fileIndex,
  passiveSend = false,
  sendDisabled = false,
  fileDropDisabled = false,
  allowAttachmentEmbedding = true,
  shellAvailable = false,
  draftKey,
  restoreFailedDraft,
  className,
  style,
  ...props
}: ChatComposerProps) {
  const userId = useAccountId()
  const shortcuts = useChatShortcuts()
  const invertSend = useInvertSend()
  const fullscreen = useFullscreenView(COMPOSER_FULLSCREEN_ID)
  const dropZoneRef = useRef<DropZoneHandle>(null)
  const editorRef = useRef<Editor | null>(null)
  const recoveredMessage = useRef<PendingMessage | null>(null)

  const { compact, layout, toolbarRef } = useMeasuredComposerLayout()
  const attachments = useComposerAttachments({ draftKey, editorRef })
  const [activeDraftKey, setActiveDraftKey] = useState(draftKey)
  const [hideAttachmentExit, setHideAttachmentExit] = useState(false)
  const [attachmentChoice, setAttachmentChoice] = useState<AttachmentChoice | null>(null)
  if (activeDraftKey !== draftKey) {
    setActiveDraftKey(draftKey)
    if (hideAttachmentExit) setHideAttachmentExit(false)
    if (attachmentChoice) setAttachmentChoice(null)
  }
  useEffect(() => {
    recoveredMessage.current = null
  }, [draftKey])
  const shares = useComposerSharePaste(draftKey, attachments.addSharedFiles)
  if (!allowAttachmentEmbedding && attachmentChoice) setAttachmentChoice(null)

  const {
    sending,
    failed,
    isSending,
    send,
    discardFailed,
  } = useComposerSubmission(draftKey, onSubmit)

  const {
    activeMention,
    clearEditor,
    commandText,
    handleEditorReady,
    handleSurfaceMouseDown,
    hasText,
    isShellMode,
    isReady,
    restorePendingMessage,
    setEditorText,
  } = useComposerEditor({
    draftKey,
    editorRef,
    inputRef,
    onRestoreMessage: (pending) => {
      attachments.restoreAttachments(pending)
      if (draftKey && pending.replyQuotes) {
        setReplyTargets(userId, draftKey, pending.replyQuotes)
      }
    },
    onTyping,
    canInsertStarter: attachments.isRestored && attachments.fileParts.length === 0,
    onAddFiles: () => dropZoneRef.current?.open(),
    prepareAttachmentMove: shares.isResolving
      ? undefined
      : attachments.prepareAttachmentMove,
  })

  const isProcessing = status === 'submitted' || status === 'streaming'
  const hasContent = hasText || attachments.fileParts.length > 0
  useComposerCloseGuard(hasContent)

  useEffect(() => {
    onContentChange?.(
      hasContent,
      isReady
        && attachments.isRestored
        && !attachments.processing
        && !shares.isResolving,
    )
  }, [
    hasContent,
    isReady,
    attachments.isRestored,
    attachments.processing,
    shares.isResolving,
    onContentChange,
  ])

  useEffect(() => {
    if (
      !failed?.restoreWhenEmpty
      || recoveredMessage.current === failed.message
    ) return
    if (!isReady || !attachments.isRestored || sending) return
    recoveredMessage.current = failed.message
    const hasReply = Boolean(getReplyTargets(userId, draftKey))
    const canRestore = !hasContent && !hasReply && !failed.message.role
      && !failed.message.silent
    if (canRestore && restorePendingMessage(failed.message)) {
      discardFailed(failed.message)
    }
  }, [
    failed,
    isReady,
    attachments.isRestored,
    sending,
    hasContent,
    userId,
    draftKey,
    restorePendingMessage,
    discardFailed,
  ])

  function clearComposer() {
    clearEditor()
    attachments.clearAttachmentDraft()
  }

  const isStop = evaluatingPrompt || (isProcessing && !hasContent)
  const canContinue = canContinueAgent && !isStop

  const availableCommands = commandRegistry.list(commandAvailability)
  const isCommandMode = commandText !== null
  const commandName = isCommandMode
    ? (commandText.slice(1).split(/\s+/)[0] ?? '')
    : ''
  const isTypingCommandName = isCommandMode && !/\s/.test(commandText.slice(1))
  const matchedCommand = isCommandMode
    ? commandRegistry.get(commandName, commandAvailability)
    : undefined
  const commandArgument = isCommandMode
    ? commandText.slice(1).slice(commandName.length).trim()
    : ''

  // Shell command runs in the workspace instead of being sent as a message
  const shellBlocked = isShellMode
    && (!shellAvailable || attachments.fileParts.length > 0)
  const attachmentDialogOpen = allowAttachmentEmbedding && !!attachmentChoice
    && attachmentChoice.draftKey === draftKey && !props.inert
  const sendBlocked = sendDisabled || shellBlocked || attachments.processing
  const mentions = useComposerMentions({
    activeMention,
    editorRef,
    enabled: (Boolean(fileIndex?.enabled)
      || Boolean(documentSessionId))
      && !isCommandMode,
    documentSessionId,
    fileIndex,
    resetKey: draftKey,
  })

  function handleSubmit(silent = false) {
    if (attachmentDialogOpen || props.inert || isSending() || shares.isResolving) {
      return
    }
    if (!hasContent) {
      if (canContinue) onContinueAgent?.()
      return
    }
    if (matchedCommand) {
      handleCommandSelect(matchedCommand, silent)
      return
    }
    if (sendBlocked) return

    const editor = editorRef.current
    const pending: PendingMessage = {
      content: editor ? serializeComposerContent(editor) : '',
      files: attachments.fileParts,
      originalFiles: attachments.originalFiles,
      pastedText: attachments.pastedText,
      ...(silent && { silent: true }),
    }
    const embeddableIds = pending.files.flatMap(({ id, canEmbed }) =>
      canEmbed ? [id] : []
    )
    if (!allowAttachmentEmbedding || !embeddableIds.length) {
      sendDraft(pending, editor)
      return
    }

    const doc = editor?.state.doc
    const revision = attachments.getRevision()
    setAttachmentChoice({
      draftKey,
      submit: (embed) => {
        const sameDocument = editorRef.current === editor && editor?.state.doc === doc
        if (!sameDocument || attachments.getRevision() !== revision) return
        sendDraft({
          ...pending,
          ...(embed && { embeddedFileIds: embeddableIds }),
        }, editor)
      },
    })
  }

  function chooseAttachmentEmbedding(embed: boolean) {
    setAttachmentChoice(null)
    if (attachmentDialogOpen && !sendBlocked && !shares.isResolving) {
      attachmentChoice.submit(embed)
    }
  }

  function sendDraft(pending: PendingMessage, editor: Editor | null) {
    const hasOversizedClip = pending.files.some(({ id, mediaType, share }) => {
      const byteLength = share?.byteLength ?? pending.originalFiles?.[id]?.size
      return isAttachmentClip(mediaType) && (byteLength ?? 0) > ATTACHMENT_CLIP_MAX_BYTES
    })
    if (allowAttachmentEmbedding && hasOversizedClip) {
      toast.info('Audio and video files over 10 MiB stay local.')
    }
    const replyQuotes = getReplyTargets(userId, draftKey)
    const snapshot = replyQuotes ? { ...pending, replyQuotes } : pending
    void send(snapshot, {
      restoreWhenEmpty: restoreFailedDraft,
      clearDraft: () => {
        if (draftKey && replyQuotes) setReplyTargets(userId, draftKey)
        if (pending.files.length) setHideAttachmentExit(true)
        clearComposer()
        attachments.resetAttachments()
        const clearedDoc = editor?.state.doc
        const clearedAttachments = attachments.getRevision()
        return () => {
          const sameDocument = editorRef.current === editor
            && editor?.state.doc === clearedDoc
          if (!sameDocument || attachments.getRevision() !== clearedAttachments) {
            return false
          }
          if (getReplyTargets(userId, draftKey)) return false
          return restorePendingMessage(snapshot)
        }
      },
    })
  }

  function handleCommandSelect(command: CommandDefinition, silent = false) {
    if (props.inert || isSending()) return
    if (!onRunCommand) return
    if (command.requiresArgument && !commandArgument) {
      handleCommandAutocomplete(command)
      return
    }

    onRunCommand(command.name, commandArgument, silent)
    clearComposer()
  }

  function handleCommandAutocomplete(command: CommandDefinition) {
    setEditorText(`/${command.name} `)
  }

  function handleEditorKeyDown(
    e: KeyboardEvent,
    onInterpreterEnter: () => boolean,
  ): boolean {
    if (mentions.handleKey(e)) return true

    // Escape stops an in-flight or debouncing agent turn if not fullscreen
    if (e.key === 'Escape' && isStop && !fullscreen.active) {
      onStop?.()
      return true
    }

    // Up edits the last user message (empty composer)
    if (e.key === 'ArrowUp' && !hasContent && !isCommandMode) {
      return shortcuts?.editLatestUserMessage() ?? false
    }

    // In command mode, Enter runs the matched command
    if (isCommandMode && e.key === 'Enter' && !e.shiftKey) {
      if (matchedCommand) {
        handleCommandSelect(matchedCommand, e.ctrlKey || e.metaKey)
      }
      return true
    }

    if (e.key !== 'Enter') return false

    if (!isShellMode && onInterpreterEnter()) return true

    const modifier = e.ctrlKey || e.metaKey

    // Ctrl+Enter is the secondary send (silent message by default)
    if (modifier) {
      if (!hasContent) {
        // Without content it invokes the agent
        if (canContinue) handleSubmit()
        return true
      }
      handleSubmit(!passiveSend)
      return true
    }

    // Between Enter and Shift+Enter, invertSend decides which one sends
    const isSendChord = invertSend ? e.shiftKey : !e.shiftKey
    if (isSendChord) {
      if (!hasContent) {
        if (canContinue) handleSubmit()
        return true
      }
      // Primary send (silent when passiveSend is on)
      handleSubmit(passiveSend)
      return true
    }

    // Keep plain Enter available for continuation when send is inverted.
    if (!e.shiftKey && !hasContent && canContinue) {
      handleSubmit()
      return true
    }

    // Newline insertion
    return false
  }

  function handleEditorPaste(e: ClipboardEvent, slice: Slice): boolean {
    const pasted = e.clipboardData?.files

    if (pasted && pasted.length > 0) {
      void handleFilePick(Array.from(pasted))
      return true
    }

    const text = e.clipboardData?.getData('text/plain') ?? ''
    const editor = editorRef.current
    if (editor && pasteComposerShellText(editor, text)) return true

    const commandMode = isCommandMode || isShellMode
    if (shouldAttachTextPaste(text, commandMode)) {
      const position = editor?.state.selection.from ?? 0
      void attachments.addLargeTextPaste(text, position)
      return true
    }
    const isEmptyDoc = editor ? !editor.state.doc.textContent : !hasText
    const pastedSlashCommand = isEmptyDoc && text.startsWith('/')
    if (editor && !commandMode && !pastedSlashCommand) {
      if (shares.pasteShareLinks(editor, e, slice)) return true
    }

    return false
  }

  function handleFilePick(picked: ComposerFileBatch) {
    if (props.inert) return
    return addFilesToDraft(picked)
  }

  function handleViewportFileDrop(picked: ComposerFileBatch) {
    if (fileDropDisabled) return
    return addFilesToDraft(picked)
  }

  async function addFilesToDraft(picked: ComposerFileBatch) {
    if (!(await attachments.addFiles(picked))) return
    dropZoneRef.current?.clear()
    const editor = editorRef.current
    if (!editor || editor.isDestroyed || props.inert) return
    if (!isCovered(editor.view.dom)) {
      editor.commands.focus(null, { scrollIntoView: false })
    }
  }

  const placeholder = (activeAgentName
    ? `Send a message to ${truncate(activeAgentName, PLACEHOLDER_NAME_MAX)}`
    : 'Send a message') + (compact || !onRunCommand ? '' : ' (or type / for commands)')

  const shellHint = shellBlocked
    ? attachments.fileParts.length > 0
      ? 'Shell commands cannot carry attachments'
      : 'Shell commands require admin access'
    : null

  return (
    <ComposerLayoutProvider value={layout}>
      <FullscreenEditor id={COMPOSER_FULLSCREEN_ID} disabled={props.inert}>
        <DropZone
          ref={dropZoneRef}
          onDrop={handleFilePick}
          noDrag // file drags belong to the viewport
          preventDropOnDocument={false}
          noPaste // pasting is owned by the editor
          noInputEvents
          noFocus
          className={cn(
            'bg-m3-surface-container-low supports-backdrop-filter:bg-m3-surface-container-low/80 pointer-events-auto relative w-full rounded-3xl supports-backdrop-filter:backdrop-blur-2xl',
            className,
            fullscreenFill,
            'group-data-fullscreen/fullscreen:flex group-data-fullscreen/fullscreen:flex-col',
          )}
          style={style}
        >
          <ComposerFileDrop
            disabled={fileDropDisabled}
            draftKey={draftKey}
            pickerRef={dropZoneRef}
            onDrop={handleViewportFileDrop}
          />
          {isTypingCommandName && (
            <CommandPicker
              query={commandName}
              commands={availableCommands}
              onSelect={handleCommandSelect}
              onAutocomplete={handleCommandAutocomplete}
              onDismiss={clearComposer}
            />
          )}
          {mentions.open && (
            <FileMentionPicker
              matches={mentions.matches}
              selectedIndex={mentions.selectedIndex}
              onSelectedIndexChange={mentions.setSelectedIndex}
              onSelect={mentions.select}
            />
          )}
          {shellHint && <Hint>{shellHint}</Hint>}
          <InputGroup
            data-slot='chat-box'
            className={cn(
              'w-full overflow-hidden rounded-3xl! bg-transparent pt-1',
              fullscreenFill,
            )}
            {...props}
            onMouseDown={handleSurfaceMouseDown}
          >
            {notice}
            {failed && (
              <ComposerSendFailure
                sendDisabled={sendDisabled}
                sending={sending}
                onRetry={() => void send(failed.message)}
                onDismiss={() => discardFailed(failed.message)}
              />
            )}
            <FileStrip
              files={attachments.files}
              className='max-h-[min(40dvh,20rem)] overflow-x-hidden overflow-y-auto'
              hideOnExit={hideAttachmentExit}
              onRemove={(id) => {
                setHideAttachmentExit(false)
                attachments.removeFile(id)
              }}
              onInsertInline={(id) => {
                setHideAttachmentExit(false)
                attachments.insertInline(id)
              }}
            />
            <FullscreenEditor.Toolbar className='mr-1 self-stretch group-data-fullscreen/fullscreen:mr-0' />
            <div
              data-slot='composer-scroll-viewport'
              className={cn(
                'max-h-60 min-h-9 w-full overflow-y-auto px-5',
                fullscreenFill,
                fullscreenGrow,
              )}
              style={{
                fontFamily: 'var(--chat-font-family)',
                fontSize: 'var(--chat-font-size)',
              }}
            >
              <Suspense fallback={null}>
                <ComposerEditor
                  interpreter
                  placeholder={placeholder}
                  autoFocus={focusOnMount}
                  editorClassName='pt-2 pr-6! group-data-[fullscreen]/fullscreen:pr-0!'
                  onReady={handleEditorReady}
                  handleKeyDown={(_view, event, onInterpreterEnter) =>
                    handleEditorKeyDown(event, onInterpreterEnter)}
                  handlePaste={(_view, event, slice) => handleEditorPaste(event, slice)}
                />
              </Suspense>
            </div>
            <InputGroup.Addon
              ref={toolbarRef}
              align='block-end'
              className='px-3 pt-4 pb-2.5'
            >
              <span className='bg-m3-surface-container flex min-w-0 shrink items-center gap-1 rounded-full px-[5.5px] py-1'>
                <ComposerActions
                  mode={mode}
                  onAddFiles={() => dropZoneRef.current?.open()}
                />
                {startContent && (
                  <>
                    <div className='bg-border/80 h-7 w-px shrink-0' />
                    {startContent}
                  </>
                )}
              </span>
              <div className='ml-auto flex shrink-0 items-center gap-1'>
                {!hideTokenWidget && <TokenWidget />}
                <SendButton
                  isStop={isStop}
                  sending={sending}
                  disabled={(isStop ? stopDisabled : !hasContent && !canContinue)
                    || (!isStop && shares.isResolving)
                    || (!isStop && attachments.processing)
                    || (sendDisabled && hasContent)
                    || shellBlocked}
                  canSendSilently={hasContent && !isStop}
                  canContinueAgent={canContinue}
                  onSend={handleSubmit}
                  onStop={onStop}
                  onContinueAgent={onContinueAgent}
                />
              </div>
            </InputGroup.Addon>
          </InputGroup>
        </DropZone>
        <AttachmentEmbeddingDialog
          open={attachmentDialogOpen}
          fullscreen={fullscreen.active}
          onChoose={chooseAttachmentEmbedding}
          onDismiss={() => setAttachmentChoice(null)}
        />
      </FullscreenEditor>
    </ComposerLayoutProvider>
  )
}

function Hint({ children }: { children: React.ReactNode }) {
  return (
    <div
      data-slot='shell-hint'
      className='bg-m3-surface-container-low text-muted-foreground absolute right-2 bottom-full left-2 mb-1.5 flex items-center gap-2 rounded-xl border px-3 py-2 text-xs shadow-lg'
    >
      <MessageSquareWarningIcon className='size-4 shrink-0' />
      {children}
    </div>
  )
}
