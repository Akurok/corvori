import { Terminal, TERMINAL_BOX, type TerminalHandle, TerminalOutputLoading } from '@/components/ui/terminal'
import { TerminalText } from '@/components/ui/terminal-text'
import { useActiveSessionId } from '@/hooks/chat/session'
import { useShellFocus } from '@/hooks/chat/shell-focus'
import { useIsWorkspaceAdmin } from '@/hooks/chat/tools'
import { useDebouncedCallback } from '@/hooks/debounce'
import { useLatch } from '@/hooks/latch'
import { useTerminalFeed } from '@/hooks/terminal-feed'
import { cn } from '@/lib/utils'
import { api } from '@cv/convex/_generated/api'
import type { Id } from '@cv/convex/_generated/dataModel'
import { needsEmulator } from '@cv/core/shell/ansi'
import { useAction } from 'convex/react'
import { type RefObject, useEffect, useMemo, useRef, useState } from 'react'

import { useMessageList } from '../message-list/message-list-context'
import { HighlightedCommand } from './highlighted-command'

const TERMINAL_WRAPPER_CLASS =
  'bg-terminal-bg rounded-(--work-surface-inner-radius) p-2 border rounded-md'

const TERMINAL_EMPTY_CLASS =
  'text-muted-foreground font-mono text-xs leading-[1.35] select-none'

type ShellCommandHeaderProps = {
  command?: string
  cwd?: string
  plain?: boolean
  className?: string
}

/** Shows the command and working directory at the top of an expanded shell box. */
export function ShellCommandHeader({
  command,
  cwd,
  plain = false,
  className,
}: ShellCommandHeaderProps) {
  const shortCwd = cwd?.replace(/^(session|agent):\/\/.*/s, '$1://')
  if (!command && !shortCwd) return null

  return (
    <div
      data-slot='shell-command-header'
      className={cn('font-mono text-xs leading-[1.35]', className)}
    >
      {shortCwd && (
        <div className='text-muted-foreground text-[11px] break-all'>
          cwd: {shortCwd}
        </div>
      )}
      {command && (
        <div className='break-all whitespace-pre-wrap'>
          <span aria-hidden className='text-muted-foreground select-none'>
            {'$ '}
          </span>
          {plain
            ? (
              <span
                data-slot='shell-command'
                className='text-muted-foreground break-all whitespace-pre-wrap select-text'
              >
                <code>{command}</code>
              </span>
            )
            : (
              <HighlightedCommand
                command={command}
                wrap
                className='select-text'
              />
            )}
        </div>
      )}
    </div>
  )
}

type ShellTerminalPlaceholderProps = {
  command?: string
  cwd?: string
  label?: string
}

/** Terminal-framed placeholder shown while shell output defers or loads. */
export function ShellTerminalPlaceholder({
  command,
  cwd,
  label,
}: ShellTerminalPlaceholderProps) {
  return (
    <div data-slot='terminal-wrapper' className={TERMINAL_WRAPPER_CLASS}>
      <div className={TERMINAL_BOX}>
        <ShellCommandHeader command={command} cwd={cwd} plain />
        {label
          ? <div data-slot='terminal-empty' className={TERMINAL_EMPTY_CLASS}>{label}</div>
          : <TerminalOutputLoading className='block' />}
      </div>
    </div>
  )
}

type ShellTextOutputProps = {
  command?: string
  cwd?: string
  text?: string
  emptyLabel?: string
}

/** Terminal-styled box for non-PTY shell output or command-only views. */
export function ShellTextOutput({
  command,
  cwd,
  text,
  emptyLabel = '(no output)',
}: ShellTextOutputProps) {
  const hasText = typeof text === 'string' && text.trim() !== ''

  return (
    <div data-slot='terminal-wrapper' className={TERMINAL_WRAPPER_CLASS}>
      <div className='h-72 overflow-auto overscroll-contain'>
        <ShellCommandHeader command={command} cwd={cwd} />
        {hasText
          ? (
            <pre className='text-m3-on-surface overflow-x-hidden font-mono text-xs leading-[1.35] wrap-anywhere whitespace-pre-wrap'>
              {text}
            </pre>
          )
          : emptyLabel && (
            <div data-slot='terminal-empty' className={TERMINAL_EMPTY_CLASS}>
              {emptyLabel}
            </div>
          )}
      </div>
    </div>
  )
}

type ShellTerminalProps = {
  jobId: string | undefined
  wrapperRef: RefObject<HTMLDivElement | null>
  onMountChange: (mounted: boolean) => void
  command?: string
  cwd?: string
  term: string
  termOffset: number
  live: boolean
  inputAllowed: boolean
  focusWhenReady: boolean
  showingFull: boolean
  latchKey: string
  waiting: boolean
  emptyLabel?: string
}

export function ShellTerminal({
  jobId,
  wrapperRef,
  command,
  cwd,
  emptyLabel,
  ...props
}: ShellTerminalProps) {
  return (
    <div
      ref={wrapperRef}
      data-slot='terminal-wrapper'
      className={cn(
        TERMINAL_WRAPPER_CLASS,
        'has-focus-visible:outline-1 has-focus-visible:-outline-offset-1',
      )}
    >
      {jobId
        ? (
          <JobTerminal
            key={jobId}
            jobId={jobId}
            wrapperRef={wrapperRef}
            command={command}
            cwd={cwd}
            emptyLabel={emptyLabel}
            {...props}
          />
        )
        : (
          <div aria-busy='true' className={TERMINAL_BOX}>
            <ShellCommandHeader command={command} cwd={cwd} />
            <div data-slot='terminal-empty' className={TERMINAL_EMPTY_CLASS}>
              {emptyLabel ?? '(waiting for output…)'}
            </div>
          </div>
        )}
    </div>
  )
}

type JobTerminalProps = Omit<ShellTerminalProps, 'jobId'> & { jobId: string }

function JobTerminal({
  jobId,
  wrapperRef,
  onMountChange,
  command,
  cwd,
  term,
  termOffset,
  live,
  inputAllowed,
  focusWhenReady,
  showingFull,
  latchKey,
  waiting,
  emptyLabel,
}: JobTerminalProps) {
  const sessionId = useActiveSessionId() as Id<'sessions'> | null
  const isAdmin = useIsWorkspaceAdmin()
  const trackPendingLayout = useMessageList()?.trackPendingLayout
  const handleRef = useRef<TerminalHandle>(null)
  const [ready, setReady] = useState(false)
  const writeTerminal = useAction(api.actions.terminals.write)
  const resizeTerminal = useAction(api.actions.terminals.resize)
  const sentDimensionsRef = useRef<[number, number] | null>(null)

  const cursorAddressed = useMemo(() => needsEmulator(term), [term])
  const emulator = useLatch(
    `emulator:${latchKey}`,
    inputAllowed || waiting || cursorAddressed,
  )
  useEffect(() => {
    onMountChange(true)
    return () => onMountChange(false)
  }, [onMountChange])

  const interactive = live && inputAllowed && isAdmin && sessionId !== null
  const resetFeed = useTerminalFeed(handleRef, term, termOffset)
  useShellFocus(jobId, ready && focusWhenReady, wrapperRef, handleRef)

  useEffect(() => {
    if (!showingFull) return
    resetFeed()
  }, [showingFull, resetFeed])

  const resize = useDebouncedCallback((cols: number, rows: number) => {
    if (!live || !isAdmin || !sessionId) return
    const sent = sentDimensionsRef.current
    // Skip dimensions already sent. A redundant pty resize raises SIGWINCH,
    // the program redraws, and the new output goes back into fit, causing a loop.
    if (sent && sent[0] === cols && sent[1] === rows) return
    sentDimensionsRef.current = [cols, rows]
    void resizeTerminal({ sessionId, jobId, cols, rows }).catch(() => {})
  }, 500)

  if (!emulator) {
    return (
      <TerminalText
        ref={handleRef}
        header={<ShellCommandHeader command={command} cwd={cwd} />}
        emptyLabel={emptyLabel}
        trackPendingLayout={trackPendingLayout}
        onReady={resetFeed}
        className='h-72 focus-visible:outline-hidden'
      />
    )
  }

  const showEmulatorEmpty = ready && Boolean(emptyLabel) && !interactive

  return (
    <div className={cn(TERMINAL_BOX, 'flex flex-col')}>
      <ShellCommandHeader
        command={command}
        cwd={cwd}
        className='max-h-24 shrink-0 overflow-auto'
      />
      <div className='relative min-h-0 flex-1'>
        <Terminal
          ref={handleRef}
          readOnly={!interactive}
          className={cn(
            'h-full',
            showEmulatorEmpty && '[&>.xterm]:opacity-0',
          )}
          onReady={() => {
            resetFeed()
            setReady(true)
          }}
          onData={(data) => {
            if (!interactive) return
            void writeTerminal({ sessionId, jobId, data }).catch(() => {})
          }}
          onResize={resize.run}
        />
        {showEmulatorEmpty && (
          <div
            data-slot='terminal-empty'
            className={cn(
              TERMINAL_EMPTY_CLASS,
              'pointer-events-none absolute inset-x-0 top-0',
            )}
          >
            {emptyLabel}
          </div>
        )}
      </div>
    </div>
  )
}
