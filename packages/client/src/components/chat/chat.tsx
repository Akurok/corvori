import { CodeAppearanceContext } from '@/components/markdown/code-appearance'
import { DialogErrorBoundary } from '@/components/ui'
import { Spinner } from '@/components/ui/spinner'
import { useResolvedSettings } from '@/hooks/chat/resolved-settings'
import { useChatShellState } from '@/hooks/chat/shell-state'
import type { PendingMessage } from '@/lib/chat'
import { isDocumentsPath, isTasksPath } from '@/lib/chat/paths'
import { cn } from '@/lib/utils'
import { lazy, Suspense, useMemo, useState } from 'react'
import { useLocation } from 'wouter'

import { ChatSession } from './chat-session'
import { ChatSidebars } from './chat-sidebars'
import type { ChatProps } from './chat-types'
import { DraftRestoreDialog } from './draft-restore-dialog'
import { EmptyChat } from './empty-chat'
import { AgentSettings } from './entities/agent/agent-settings'
import { UserSettings } from './entities/user/user-settings'
import { ScriptManager } from './messages/editor/menu/script-manager'
import { ChatSearchProvider } from './search'

const Documents = lazy(() => import('../documents/workspace'))
const TasksPage = lazy(() => import('./tasks/tasks-page'))

export type { ChatProps } from './chat-types'

export function Chat(props: ChatProps) {
  const [path] = useLocation()
  const documentsOpen = isDocumentsPath(path)
  const tasksOpen = isTasksPath(path)
  const [firstMessages, setFirstMessages] = useState<Record<string, PendingMessage>>({})

  const {
    activeSessionId,
    activeAgentName,
    activeAgentDisplay,
    markSessionSettled,
    style,
  } = useChatShellState(props.layoutConstraint)

  const firstMessage = activeSessionId
    ? firstMessages[activeSessionId]
    : undefined
  const { codeBlockHighlighting, codeBlockLineNumbers } = useResolvedSettings()

  const codeAppearance = useMemo(
    () => ({
      highlighting: codeBlockHighlighting,
      lineNumbers: codeBlockLineNumbers,
    }),
    [codeBlockHighlighting, codeBlockLineNumbers],
  )

  return (
    <CodeAppearanceContext.Provider value={codeAppearance}>
      <ChatSearchProvider>
        <ChatSidebars
          data-slot='chat-area'
          className={cn('relative flex min-h-dvh flex-row', props.className)}
          style={style}
        >
          {documentsOpen
            ? (
              <Suspense fallback={<Spinner className='m-auto' aria-label='Loading' />}>
                <Documents />
              </Suspense>
            )
            : tasksOpen
            ? (
              <Suspense fallback={<Spinner className='m-auto' aria-label='Loading' />}>
                <TasksPage />
              </Suspense>
            )
            : activeSessionId
            ? (
              <ChatSession
                sessionId={activeSessionId}
                pendingMessage={firstMessage ?? null}
                onPendingStarted={() =>
                  setFirstMessages((current) => {
                    if (current[activeSessionId] !== firstMessage) {
                      return current
                    }
                    const next = { ...current }
                    delete next[activeSessionId]
                    return next
                  })}
                activeAgentName={activeAgentName}
                activeAgentDisplay={activeAgentDisplay}
                onInitialPositionSettled={markSessionSettled}
                width={props.width}
                onError={props.onError}
              />
            )
            : (
              <EmptyChat
                onFirstMessage={(message, sessionId) =>
                  setFirstMessages((current) => ({
                    ...current,
                    [sessionId]: message,
                  }))}
                activeAgentName={activeAgentName}
                activeAgentDisplay={activeAgentDisplay}
                {...props}
              />
            )}
          <AgentSettings />
          <UserSettings />
          <DialogErrorBoundary>
            <ScriptManager />
          </DialogErrorBoundary>
          <DialogErrorBoundary>
            <DraftRestoreDialog />
          </DialogErrorBoundary>
        </ChatSidebars>
      </ChatSearchProvider>
    </CodeAppearanceContext.Provider>
  )
}
