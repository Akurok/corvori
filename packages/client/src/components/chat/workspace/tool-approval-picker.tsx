import { type PendingToolApproval, useToolApprovalPicker } from '@/hooks/chat/tool-approval'
import { useApprovalInteraction } from '@/hooks/chat/tool-approval-interaction'
import { cn } from '@/lib/utils'
import { type api } from '@cv/convex/_generated/api'
import { HOLD_HINTS, summarizeInput, toolDisplayName } from '@cv/core/approval-presentation'
import { aliasSessionPath } from '@cv/core/workspace/scoped-path'
import { Command as CommandPrimitive } from 'cmdk'
import type { FunctionReturnType } from 'convex/server'
import { lazy, type RefObject, Suspense, useRef } from 'react'

import { browserOrigin } from '@cv/core/browser'
import { BROWSER_TOOL_NAME, SHELL_TOOL_NAME } from '@cv/core/tool-names'
import { Button, Code, RippleButton, T } from '../../ui'
import { Command } from '../../ui/command'
import { ApprovalPathDetails } from './approval-evidence'
import { ApprovalOptions } from './approval-options'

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
  viewportHeight,
}: ToolApprovalPickerProps) {
  const { part } = request
  const noteRef = useRef<HTMLDivElement>(null)

  const {
    hostRequest,
    toolName,
    description,
    hold,
    actions,
    options,
    selectAction,
    selectOption,
    handleNoteReady,
  } = useToolApprovalPicker({ request, onAbort, childApproval })

  const site = toolName === BROWSER_TOOL_NAME && browserOrigin(part.input)
  const actionName = hostRequest
    ? 'Run outside the sandbox'
    : toolDisplayName(toolName, part.input, part.title)
  const cwd = toolName === SHELL_TOOL_NAME
    ? part.approvalHostReview?.cwd ?? (part.input as { cwd?: unknown } | undefined)?.cwd
    : undefined
  const sessionRoot = part.approvalSessionRoot
  const paths = part.approvalPaths?.map(path => aliasSessionPath(path, sessionRoot))
  const directoryApproval = !!part.approvalWriteDirs?.length
  const sensitivePaths = part.approvalSensitivePaths
    ?.map(path => aliasSessionPath(path, sessionRoot))
  const displayCwd = typeof cwd === 'string' && cwd.trim()
    ? hostRequest ? cwd : aliasSessionPath(cwd, sessionRoot)
    : undefined
  const shellPermission = toolName === SHELL_TOOL_NAME && hold !== 'paths'
    ? hostRequest ? 'host' : 'command'
    : undefined

  const {
    rootRef,
    actionsRef,
    selectedAction,
    setSelectedAction,
    handlePickerKey,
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
      onKeyDownCapture={handlePickerKey}
      className={cn(
        'bg-m3-surface-container-low flex max-h-[min(80dvh,42rem)] w-full flex-col overflow-hidden rounded-xl border shadow-lg outline-none',
        className,
      )}
      style={viewportHeight === undefined
        ? undefined
        : { maxHeight: `min(80dvh, 42rem, ${Math.max(0, viewportHeight - 32)}px)` }}
    >
      <div className='flex min-h-0 flex-col space-y-2 p-3'>
        <div className='min-h-0 space-y-2 overflow-y-auto'>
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
            <div className='ml-1 min-w-0 text-sm wrap-anywhere'>
              <span className='text-muted-foreground'>{site ? 'Open' : 'Approve:'}</span>
              {' '}
              <span className='text-foreground font-medium'>
                {site || actionName}
              </span>
              {site && '?'}
            </div>
            {onHide && (
              <RippleButton
                size='sm'
                variant='stealth'
                tabIndex={-1}
                onClick={onHide}
              >
                Hide
              </RippleButton>
            )}
          </div>
          {!site && (
            <Code
              text={summarizeInput(toolName, part.input)}
              language={toolName === SHELL_TOOL_NAME ? 'shell' : undefined}
              className='mx-auto w-full'
              innerClassName='max-h-40 py-0 border-0'
              noLoadingIndicator
              wordWrap
            />
          )}
          {displayCwd && (
            <div className='text-muted-foreground -mt-2 ml-6 text-xs break-all'>
              cwd: {displayCwd}
            </div>
          )}
          {description && (
            <div className='text-muted-foreground -mt-1 mr-2.5 ml-6 text-xs font-semibold'>
              {description}
            </div>
          )}
          <T.hr className='mx-auto w-[calc(100%-(var(--spacing)*2.5))]' />
          {hold && !directoryApproval && !sensitivePaths?.length && (
            <div className='text-muted-foreground ml-2 text-xs'>{HOLD_HINTS[hold]}</div>
          )}
          {!!sensitivePaths?.length && (
            <>
              <p className='text-muted-foreground ml-2 text-xs'>
                This request would directly access the following sensitive files.
              </p>
              <ApprovalPathDetails paths={sensitivePaths} />
            </>
          )}
          {directoryApproval && (
            <p className='text-muted-foreground ml-2 text-xs'>
              Allow changes to files in these directories and their subfolders?
            </p>
          )}
          {!!paths?.length && <ApprovalPathDetails paths={paths} />}
        </div>
        <div className='@container/approval-actions relative shrink-0'>
          <Command
            ref={actionsRef}
            tabIndex={0}
            role='group'
            aria-label='Approval actions'
            loop
            shouldFilter={false}
            value={selectedAction}
            onValueChange={setSelectedAction}
            onKeyDownCapture={(event) => {
              if (event.target === event.currentTarget) handleActionKey(event)
            }}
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
                <div
                  key={action.id}
                  className={cn(
                    'flex items-center',
                    action.approved && options.length > 0
                      && 'hover:bg-m3-surface-container-high has-data-[selected=true]:bg-m3-surface-container-high rounded-lg',
                  )}
                >
                  <CommandPrimitive.Item
                    value={action.id}
                    onSelect={() => selectAction(action)}
                    asChild
                  >
                    <Button
                      variant='plain'
                      size={null}
                      tabIndex={-1}
                      aria-keyshortcuts={action.shortcut}
                      className={cn(
                        'flex h-10 min-w-0 flex-1 cursor-pointer justify-start rounded-lg px-3',
                        action.approved && options.length > 0
                          ? 'rounded-r-none'
                          : 'data-[selected=true]:bg-m3-surface-container-high data-[selected=false]:hover:bg-m3-surface-container',
                      )}
                    >
                      <kbd
                        aria-hidden='true'
                        className='text-muted-foreground bg-muted rounded shrink-0 px-1.5 py-0.5 font-mono text-[11px]'
                      >
                        {action.shortcut}
                      </kbd>
                      <span className='min-w-0 truncate'>{action.label}</span>
                    </Button>
                  </CommandPrimitive.Item>
                  {action.approved && !!options.length && (
                    <ApprovalOptions
                      options={options}
                      requiredPaths={hold === 'paths' ? paths ?? [] : []}
                      shellPermission={shellPermission}
                      onSelect={selectOption}
                      onHighlight={() => setSelectedAction(action.id)}
                      canHighlightOnPointer={() =>
                        !noteRef.current?.contains(document.activeElement)}
                    />
                  )}
                </div>
              ))}
            </Command.CommandList>
          </Command>
        </div>
        <div
          data-slot='approval-note'
          ref={noteRef}
          onKeyDownCapture={handleNoteKey}
          className='bg-background/60 max-h-32 shrink-0 overflow-y-auto rounded-lg border px-3 py-1.5'
          style={{
            fontFamily: 'var(--chat-font-family)',
            fontSize: 'var(--chat-font-size)',
          }}
        >
          <Suspense fallback={<div aria-hidden className='h-8' />}>
            <ComposerEditor
              placeholder='Add a note (optional)…'
              autoFocus={false}
              editorClassName='min-h-8! content-center [&_p]:mt-0!'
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
  viewportHeight?: number
}
