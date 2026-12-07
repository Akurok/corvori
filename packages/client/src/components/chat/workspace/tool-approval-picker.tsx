import { type PendingToolApproval, useToolApprovalPicker } from '@/hooks/chat/tool-approval'
import { useApprovalInteraction } from '@/hooks/chat/tool-approval-interaction'
import { cn } from '@/lib/utils'
import { type api } from '@cv/convex/_generated/api'
import { HOLD_HINTS, summarizeInput, toolDisplayName } from '@cv/core/approval-presentation'
import { describeShellDenial } from '@cv/core/shell/retry'
import { aliasSessionPath } from '@cv/core/workspace/scoped-path'
import type { FunctionReturnType } from 'convex/server'
import { lazy, type RefObject, Suspense, useRef } from 'react'

import { SHELL_TOOL_NAME } from '@cv/core/tool-names'
import { Button, Code, T } from '../../ui'
import { Command } from '../../ui/command'

const ComposerEditor = lazy(() =>
  import('../composer/composer-editor').then((module) => ({
    default: module.ComposerEditor,
  }))
)

export type SubagentApproval = FunctionReturnType<
  typeof api.subagents.pendingApprovals
>[number]

export function ToolApprovalPicker({
  request,
  className,
  focusOnOpen = false,
  restoreFocusRef,
  onAbort,
  onHide,
  childApproval,
}: ToolApprovalPickerProps) {
  const { part } = request
  const noteRef = useRef<HTMLDivElement>(null)

  const {
    planApproval,
    retry,
    toolName,
    description,
    hold,
    actions,
    selectAction,
    handleNoteReady,
  } = useToolApprovalPicker({ request, onAbort, childApproval })

  const cwd = toolName === SHELL_TOOL_NAME
    ? (part.input as { cwd?: unknown } | undefined)?.cwd
    : undefined
  const sessionRoot = part.approvalSessionRoot

  const {
    rootRef,
    actionsRef,
    selectedAction,
    setSelectedAction,
    handleActionKey,
    handleNoteKey,
  } = useApprovalInteraction({
    actions,
    selectAction,
    focusOnOpen,
    restoreFocusRef,
  })

  return (
    <div
      data-slot='tool-approval-picker'
      ref={rootRef}
      className={cn(
        'bg-m3-surface-container-low w-full overflow-hidden rounded-xl border shadow-lg outline-none',
        className,
      )}
    >
      <div className='space-y-2 p-3'>
        {childApproval && (
          <div className='text-muted-foreground text-xs'>
            Sub-agent:{' '}
            <span className='text-foreground font-medium'>
              {childApproval.agentName}
            </span>
            {childApproval.title && ` · ${childApproval.title}`}
          </div>
        )}
        <div className='flex min-h-8 items-center justify-between gap-2'>
          {planApproval
            ? (
              <div className='text-foreground text-sm font-medium'>
                {planApproval.heading}
              </div>
            )
            : (
              <div className='text-sm'>
                <span className='text-muted-foreground ml-1'>Approve:</span>
                {' '}
                <span className='text-foreground font-medium'>
                  {toolDisplayName(toolName, part.input, part.title)}
                </span>
              </div>
            )}
          {onHide && (
            <Button size='sm' variant='stealth' onClick={onHide}>
              Hide
            </Button>
          )}
        </div>
        {!planApproval && (
          <>
            <Code
              text={summarizeInput(toolName, part.input)}
              language={toolName === SHELL_TOOL_NAME ? 'shell' : undefined}
              className='mx-auto w-full'
              innerClassName='max-h-40 py-0 border-0'
              noLoadingIndicator
              wordWrap
            />
            {retry
              && part.sandboxDenials?.map((denial) => {
                const target = denial.access === 'filesystem' && denial.target
                  ? aliasSessionPath(denial.target, sessionRoot)
                  : denial.target
                return (
                  <div
                    key={describeShellDenial(denial)}
                    className='text-muted-foreground ml-6 text-xs break-all'
                  >
                    Sandbox blocked {describeShellDenial({ ...denial, target })}
                  </div>
                )
              })}
            {typeof cwd === 'string' && cwd.trim() && (
              <div className='text-muted-foreground -mt-2 ml-6 text-xs break-all'>
                cwd: {aliasSessionPath(cwd, sessionRoot)}
              </div>
            )}
            {description && (
              <div className='text-muted-foreground -mt-1 mr-2.5 ml-6 text-xs font-semibold'>
                {description}
              </div>
            )}
          </>
        )}
        <T.hr className='mx-auto w-[calc(100%-(var(--spacing)*2.5))]' />
        {hold && (
          <div className='text-muted-foreground ml-2 text-xs'>
            {HOLD_HINTS[hold]}
            {hold === 'paths'
              && part.approvalPaths?.map((path) => (
                <div key={path} className='break-all'>
                  {aliasSessionPath(path, sessionRoot)}
                </div>
              ))}
          </div>
        )}
        <Command
          ref={actionsRef}
          tabIndex={0}
          role='group'
          aria-label='Approval actions'
          loop
          shouldFilter={false}
          value={selectedAction}
          onValueChange={setSelectedAction}
          onKeyDownCapture={handleActionKey}
          onPointerMoveCapture={(event) => {
            // Keep the keyboard choice stable while the note is focused.
            const noteFocused = noteRef.current
              ?.contains(document.activeElement)
            if (noteFocused || event.pointerType === 'touch') {
              event.stopPropagation()
            }
          }}
          className='outline-none'
        >
          <Command.CommandList>
            {actions.map((action) => (
              <Command.CommandItem
                key={action.id}
                value={action.id}
                onSelect={() => selectAction(action)}
                className='data-[selected=false]:hover:bg-m3-surface-container flex items-center gap-2 rounded-lg px-3 py-2.5'
              >
                <span className='min-w-0 flex-1 truncate text-sm font-medium whitespace-nowrap'>
                  {action.label}
                </span>
                <kbd
                  data-slot='command-shortcut'
                  className='text-muted-foreground bg-muted rounded ml-auto shrink-0 px-1.5 py-0.5 font-mono text-[11px] uppercase'
                >
                  {action.shortcut}
                </kbd>
              </Command.CommandItem>
            ))}
          </Command.CommandList>
        </Command>
        <div
          data-slot='approval-note'
          ref={noteRef}
          onKeyDownCapture={handleNoteKey}
          className='bg-background/60 max-h-32 overflow-y-auto rounded-lg border px-3 py-1.5'
          style={{
            fontFamily: 'var(--chat-font-family)',
            fontSize: 'var(--chat-font-size)',
          }}
        >
          <Suspense fallback={<div aria-hidden className='h-8' />}>
            <ComposerEditor
              placeholder='Add a note (optional)…'
              autoFocus={false}
              editorClassName='min-h-8! [&_p]:mt-0!'
              onReady={handleNoteReady}
            />
          </Suspense>
        </div>
      </div>
    </div>
  )
}

export type ToolApprovalPickerProps = {
  request: PendingToolApproval
  className?: string
  focusOnOpen?: boolean
  restoreFocusRef?: RefObject<{ focus(options?: FocusOptions): void } | null>
  onAbort?: () => void
  onHide?: () => void
  childApproval?: SubagentApproval
}
