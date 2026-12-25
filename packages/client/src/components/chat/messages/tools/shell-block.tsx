import { Button } from '@/components/ui'
import { ArrowDownFromLineIcon, BanIcon } from '@/components/ui/icons'
import { useIsWorkspaceAdmin } from '@/hooks/chat'
import { useActiveSessionId } from '@/hooks/chat/session'
import { useJobTail, useLiveShellJob } from '@/hooks/chat/terminals'
import { useToolOutput } from '@/hooks/chat/tool-output'
import { useLatch } from '@/hooks/latch'
import { isToolInFlight, type ShellToolOutput } from '@/lib/chat'
import { hasToolFailed } from '@/lib/chat/parts'
import { parseOutputValue } from '@/lib/chat/tool-output'
import { toast } from '@/lib/notifications'
import { cn } from '@/lib/utils'
import { api } from '@cv/convex/_generated/api'
import type { Id } from '@cv/convex/_generated/dataModel'
import { stripTerminalCodes } from '@cv/core/shell/ansi'
import * as ToolNames from '@cv/core/tool-names'
import type { ToolUIPart } from 'ai'
import { useAction, useQuery } from 'convex/react'
import { memo, useMemo, useRef, useState } from 'react'

import { useMessageList } from '../message-list/message-list-context'
import { DeferredShellOutput } from './deferred-shell-output'
import { LoadFullOutput } from './load-full-output'
import { ShellExitFocus } from './shell-exit-focus'
import { ShellReadBlock } from './shell-read-block'
import { ShellTerminal, ShellTerminalPlaceholder, ShellTextOutput } from './shell-terminal'
import { ToolShell } from './tool-shell'

type ShellBlockProps = {
  part: ToolUIPart
  messageId: string
  forceError?: boolean
  dense?: boolean
  /** Opens user commands while they start and when output is available. */
  alwaysExpand?: boolean
}

export const ShellBlock = memo(function ShellBlock(props: ShellBlockProps) {
  return props.part.type === ToolNames.SHELL_OUTPUT_TOOL_PART_TYPE
    ? <ShellReadBlock {...props} />
    : <ShellCommandBlock {...props} />
})

function ShellCommandBlock({
  part,
  messageId,
  forceError,
  dense = true,
  alwaysExpand = false,
}: ShellBlockProps) {
  const input = part.input as
    | {
      cmd?: string
      cwd?: string
      desc?: string
    }
    | undefined

  const {
    output: rawOutput,
    hasStoredOutput,
    truncated,
    loadFull,
    loadingFull,
  } = useToolOutput(part, messageId)

  const output = part.state === 'output-available'
    ? parseOutputValue<ShellToolOutput>(part.output)
    : undefined

  const fullOutput = rawOutput === part.output
    ? undefined
    : parseOutputValue<ShellToolOutput>(rawOutput)

  const sessionId = useActiveSessionId() as Id<'sessions'> | null
  const isAdmin = useIsWorkspaceAdmin()
  const terminalRef = useRef<HTMLDivElement>(null)
  const restoreComposerFocus = useMessageList()?.restoreComposerFocus

  // Optimistic flags
  const [detached, setDetached] = useState(false)
  const [killed, setKilled] = useState(false)

  // What the sidecar knows about this shell, independently of the turn itself
  const mayBeLive = part.state !== 'output-available'
    || output?.status === 'running'
    || output?.status === 'background'
  const liveJob = useLiveShellJob(
    sessionId,
    mayBeLive && isAdmin,
    part.toolCallId,
    output?.jobId,
  )
  const jobId = output?.jobId ?? liveJob?.jobId

  const mayHaveSavedTerminal = output?.status === 'background'
    || output?.status === 'running'
  const reference = useQuery(
    api.shellJobs.reference,
    sessionId && jobId && mayHaveSavedTerminal ? { sessionId, jobId } : 'skip',
  )
  const saved = mayHaveSavedTerminal ? reference?.terminal : undefined

  const [terminalMounted, setTerminalMounted] = useState(false)
  const canTail = Boolean(jobId)
    && isAdmin
    && sessionId !== null
    && !killed
    && Boolean(liveJob)
  const tail = useJobTail(sessionId, jobId ?? '', canTail && terminalMounted)
  const tailing = canTail && tail.status !== undefined

  const optimisticBackground = detached && liveJob?.status === 'running'
  const isBackground = liveJob?.background
    ?? (output?.status === 'background' || optimisticBackground)

  // Effective status, which may be different than the persisted one
  const attestedStatus = (tailing ? tail.status : undefined) ?? liveJob?.status
  const hasSavedResult = saved && saved.status !== 'background'
    && saved.status !== 'running'
  const liveStatus = hasSavedResult
    ? saved.status
    : attestedStatus ?? saved?.status ?? output?.status
  const isLive = liveStatus === 'running' || liveStatus === 'background'
  const endedAbnormally = liveStatus === 'killed' || liveStatus === 'timeout'
    || liveStatus === 'lost'
  const exited = liveStatus === 'done' || endedAbnormally
  const terminated = killed || endedAbnormally

  // A persisted status may be stale, while this one comes directly from the sidecar
  const confirmedLive = attestedStatus === 'running' || attestedStatus === 'background'
  const failed = hasToolFailed(part, forceError)
  const inFlight = isLive || isToolInFlight(part)
  const awaitingOutput = inFlight && !failed && !terminated

  const attestedWaiting = tailing && terminalMounted ? tail.waiting : liveJob?.waiting
  const waiting = attestedWaiting ?? output?.waiting
  const interactiveShellAllowed = liveJob?.allowInteractiveShells ?? Boolean(waiting)
  const canAcceptInput = isLive && !killed && liveJob?.mode !== 'pipe'
  const inputAllowed = interactiveShellAllowed && canAcceptInput

  // Auto-expand only when the sidecar reports the job is waiting on terminal input
  const interactive = Boolean(waiting) && isLive && !isBackground && isAdmin
    && sessionId !== null
  const confirmedWaiting = confirmedLive && attestedWaiting === true
  const focusWhenReady = interactive && confirmedWaiting && inputAllowed && !detached
  const persistedTerminal = saved?.term ? saved : fullOutput?.term ? fullOutput : output
  const terminalOutput = !hasSavedResult && canTail && tail.term
    ? tail
    : persistedTerminal
  const displayTerm = terminalOutput?.term
  const hasTerminalText = useMemo(
    () => hasVisibleTerminalOutput(displayTerm),
    [displayTerm],
  )
  const exitedWithResult = exited && liveStatus !== 'lost'
  const keepEmptyTerminal = exitedWithResult && !hasTerminalText
  const terminalJobId = isLive || hasTerminalText || keepEmptyTerminal
    ? jobId
    : undefined
  const starting = awaitingOutput && !terminalJobId
  const showTerminal = Boolean(terminalJobId) || starting
  const latchKey = `${messageId}\0${part.toolCallId}`
  const wasInteractive = useLatch(
    `shell-input:${latchKey}\0${jobId ?? ''}`,
    inputAllowed && isAdmin && sessionId !== null,
  )

  const suppressJobText = Boolean(output?.jobId) && output?.status !== 'lost'
  const partText = part.state === 'output-available' && typeof part.output === 'string'
    ? part.output
    : output?.text
  const fallbackText = showTerminal || suppressJobText ? undefined : partText

  const actionJobId = isLive && !killed ? jobId : undefined
  const actionSessionId = isAdmin ? sessionId : null
  const canBackgroundJob = liveStatus === 'running' && !detached
    && !isBackground
  const hasActions = Boolean(actionSessionId) || hasStoredOutput

  const text = showTerminal ? undefined : fullOutput?.text || fallbackText
  const hasText = typeof text === 'string' && text.trim() !== ''
  const hasVisibleOutput = showTerminal ? hasTerminalText : hasText
  const emptyLabel = hasVisibleOutput
    ? undefined
    : awaitingOutput
    ? '(waiting for output…)'
    : part.state === 'approval-requested'
    ? undefined
    : '(no output)'
  const deferOutput = hasVisibleOutput || (isLive && !starting)

  const terminalView = showTerminal
    ? (
      <ShellTerminal
        jobId={terminalJobId}
        wrapperRef={terminalRef}
        onMountChange={setTerminalMounted}
        command={input?.cmd}
        cwd={input?.cwd}
        focusWhenReady={focusWhenReady}
        term={displayTerm ?? ''}
        termOffset={terminalOutput?.termOffset ?? 0}
        live={isLive}
        inputAllowed={inputAllowed}
        showingFull={fullOutput !== undefined}
        latchKey={latchKey}
        waiting={Boolean(waiting)}
        emptyLabel={emptyLabel}
      />
    )
    : (
      <ShellTextOutput
        command={input?.cmd}
        cwd={input?.cwd}
        text={text}
        emptyLabel={emptyLabel}
      />
    )

  const block = (
    <ToolShell
      data-slot='shell-block'
      className='overflow-visible'
      part={part}
      messageId={messageId}
      forceError={forceError}
      autoExpand={interactive || alwaysExpand}
      shimmer={false}
      noErrorText={showTerminal || Boolean(fallbackText)}
      dense={dense}
      label={(failed) => (
        <ShellLabel
          input={input}
          inFlight={inFlight}
          background={isBackground}
          completed={liveStatus === 'done'}
          terminated={terminated}
          failed={failed}
        />
      )}
    >
      {deferOutput
        ? (
          <DeferredShellOutput
            priority={focusWhenReady}
            fallback={
              <ShellTerminalPlaceholder
                command={input?.cmd}
                cwd={input?.cwd}
                label={emptyLabel}
              />
            }
          >
            {terminalView}
          </DeferredShellOutput>
        )
        : terminalView}
      {hasActions && (
        <div className='flex w-full items-center gap-2'>
          {actionSessionId && (
            <>
              <KillButton
                sessionId={actionSessionId}
                jobId={actionJobId}
                onKilled={() => setKilled(true)}
                onError={() => setKilled(false)}
              />
              <SendToBackgroundButton
                sessionId={actionSessionId}
                jobId={canBackgroundJob ? actionJobId : undefined}
                onDetached={() => setDetached(true)}
                onError={() => setDetached(false)}
              />
            </>
          )}
          {hasStoredOutput && (
            <LoadFullOutput
              onLoad={loadFull}
              loading={loadingFull}
              loaded={!truncated}
            />
          )}
        </div>
      )}
    </ToolShell>
  )

  return (
    <ShellExitFocus
      jobId={jobId}
      exited={exited}
      wasInteractive={wasInteractive}
      terminalRef={terminalRef}
      onExitWithFocus={restoreComposerFocus}
    >
      {block}
    </ShellExitFocus>
  )
}

/** Reports whether terminal output contains printable text beyond ANSI escapes. */
function hasVisibleTerminalOutput(value: string | undefined): boolean {
  if (!value || value.trim() === '') return false
  if (!value.includes('\u001b')) return true
  return stripTerminalCodes(value).trim() !== ''
}

type ShellLabelProps = {
  input:
    | { cmd?: string; cwd?: string; desc?: string; jobId?: string }
    | undefined
  inFlight: boolean
  background: boolean
  completed: boolean
  terminated?: boolean
  failed: boolean
}

function ShellLabel({
  input,
  inFlight,
  background,
  completed,
  terminated,
  failed,
}: ShellLabelProps) {
  const backgroundStatus = completed ? 'DONE' : 'BACKGROUND'
  const status = failed
    ? 'FAILED'
    : terminated
    ? 'TERMINATED'
    : background
    ? backgroundStatus
    : null
  const description = input?.desc?.trim()
  const command = !description && input?.cmd?.trim() ? input.cmd : undefined
  const label = description || command || 'Running command…'
  const shimmer = inFlight && !failed && !terminated

  return (
    <span className='flex min-w-0 items-baseline'>
      <span
        className={cn(
          'min-w-0 truncate',
          command && 'font-mono',
          shimmer && 'text-shimmer',
        )}
      >
        {label}
      </span>
      {status && (
        <span
          className={cn(
            'ml-2 shrink-0 font-mono text-[10px]',
            failed ? 'text-destructive' : 'text-muted-foreground',
          )}
        >
          {status}
        </span>
      )}
    </span>
  )
}

type KillButtonProps = {
  sessionId: Id<'sessions'>
  jobId?: string
  onKilled: () => void
  onError: () => void
}

function KillButton({ sessionId, jobId, onKilled, onError }: KillButtonProps) {
  const killTerminal = useAction(api.actions.terminals.kill)

  function handleClick() {
    if (!jobId) return
    onKilled()
    killTerminal({ sessionId, jobId }).catch(() => {
      onError()
      toast.error('Failed to kill terminal')
    })
  }

  return (
    <Button
      variant='input'
      size='sm'
      disabled={!jobId}
      onClick={handleClick}
      className='text-muted-foreground text-xs'
    >
      <BanIcon /> Kill Terminal
    </Button>
  )
}

type SendToBackgroundButtonProps = {
  sessionId: Id<'sessions'>
  jobId?: string
  onDetached: () => void
  onError: () => void
}

function SendToBackgroundButton({
  sessionId,
  jobId,
  onDetached,
  onError,
}: SendToBackgroundButtonProps) {
  const sendToBackground = useAction(api.actions.terminals.background)

  function handleClick() {
    if (!jobId) return
    onDetached()
    sendToBackground({ sessionId, jobId }).catch(() => {
      onError()
      toast.error('Failed to send job to the background')
    })
  }

  return (
    <Button
      variant='input'
      size='sm'
      disabled={!jobId}
      onClick={handleClick}
      className='text-muted-foreground text-xs'
    >
      <ArrowDownFromLineIcon /> Send to background
    </Button>
  )
}
