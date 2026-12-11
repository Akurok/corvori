import { Chat } from '@/components/chat/chat'
import { ChatSidebars } from '@/components/chat/chat-sidebars'
import { ChatComposer } from '@/components/chat/composer/chat-composer'
import { DraftRestoreDialog } from '@/components/chat/draft-restore-dialog'
import { EmptyChat } from '@/components/chat/empty-chat'
import { NotificationProvider } from '@/components/chat/notifications/notification-provider'
import { ChatSearchProvider } from '@/components/chat/search'
import { JoinSessionButton } from '@/components/chat/sessions/join-session'
import TasksPage from '@/components/chat/tasks/tasks-page'
import { ConfirmDialog } from '@/components/ui/confirm-dialog'
import { LightboxProvider } from '@/components/ui/lightbox'
import '@/globals.css'
import { AvatarUrlProvider } from '@/hooks/chat/avatars'
import { useActiveSessionId } from '@/hooks/chat/session'
import { StreamStoreProvider } from '@/hooks/chat/stream'
import { useView, useViewCloseGuard } from '@/hooks/view'
import type { PendingMessage } from '@/lib/chat/types'
import { applyTheme, exportSchemeCss } from '@/lib/theme'
import { generateThemeCss } from '@/lib/theme-worker'
import { ConvexQueryCacheProvider } from 'convex-helpers/react/cache'
import { ConvexProviderWithAuth } from 'convex/react'
import { useState } from 'react'
import { Link, useLocation } from 'wouter'

import { emptyChatClient, sentMessages } from './empty-chat-client'

const params = new URLSearchParams(location.search)
const shellTheme = params.has('shellTheme')
if (!shellTheme) {
  const sourceColor = '#70896b'
  const { css } = exportSchemeCss(sourceColor, true, 0)
  applyTheme({ sourceColor, mode: 'dark', contrast: 0, css })
}

function SessionThemeFixture() {
  const activeSessionId = useActiveSessionId()
  return (
    <>
      <output aria-label='Current session'>{activeSessionId}</output>
      <Link href='?fixture=empty-chat&shellTheme&id=agent-1'>
        Switch to themed agent
      </Link>
      <Link href='?fixture=empty-chat&shellTheme&id=agent-2'>
        Switch to unthemed agent
      </Link>
      <button
        onClick={async () => {
          // Drain pending theme work before resolving the selected agent.
          await generateThemeCss('#274cad', false)
          window.dispatchEvent(new Event('resolve-agent-details'))
        }}
      >
        Resolve agent details
      </button>
      <button
        onClick={async () => {
          await generateThemeCss('#ad2740', false)
          window.dispatchEvent(new Event('resolve-session-messages'))
        }}
      >
        Resolve session messages
      </button>
      <LightboxProvider>
        <NotificationProvider>
          <Chat />
        </NotificationProvider>
      </LightboxProvider>
    </>
  )
}

function CreateSessionFixture() {
  const sessionId = useActiveSessionId()
  const [firstMessage, setFirstMessage] = useState<PendingMessage>()
  const [handoffs, setHandoffs] = useState(0)
  if (!sessionId) {
    return (
      <>
        {params.has('deferCreate') && (
          <Link href='/?id=other-session'>Other session</Link>
        )}
        <EmptyChat
          onFirstMessage={(message) => {
            setHandoffs((count) => count + 1)
            setFirstMessage(message)
          }}
        />
      </>
    )
  }
  return (
    <div className='w-full'>
      {params.has('deferCreate') && (
        <button
          onClick={() => window.dispatchEvent(new Event('complete-create'))}
        >
          Complete creation
        </button>
      )}
      <output aria-label='First-message handoffs'>{handoffs}</output>
      <output aria-label='Opening message'>{firstMessage?.content || 'None'}</output>
      <output aria-label='Embedded attachment count'>
        {firstMessage?.embeddedFileIds?.length ?? 0}
      </output>
      <output aria-label='Session create calls'>
        {JSON.stringify(sentMessages)}
      </output>
      <ChatComposer
        status='ready'
        hideTokenWidget
        draftKey={sessionId}
        onSubmit={() => {}}
      />
    </div>
  )
}

function TaskNavigationFixture() {
  const [path] = useLocation()
  const sessionId = useActiveSessionId()
  const view = useView('settings')
  const [dirty, setDirty] = useState(false)
  const guard = useViewCloseGuard('settings', {
    isDirty: dirty,
    onDiscard: () => setDirty(false),
  })

  return (
    <div className='w-full'>
      <Link href='/tasks'>Open tasks</Link>
      {path.startsWith('/tasks') ? <TasksPage /> : (
        <>
          <output aria-label='Current session'>{sessionId}</output>
          {view.active
            ? <button onClick={() => setDirty(true)}>Edit settings</button>
            : <button onClick={() => view.open('profile')}>Open settings</button>}
        </>
      )}
      <ConfirmDialog
        open={guard.pending}
        title='Discard settings changes?'
        confirmText='Discard'
        cancelText='Keep editing'
        onConfirm={guard.confirm}
        onCancel={guard.cancel}
      />
      <DraftRestoreDialog />
    </div>
  )
}

export function EmptyChatFixture() {
  const chat = (
    <LightboxProvider>
      <EmptyChat onFirstMessage={() => {}} />
    </LightboxProvider>
  )
  return (
    <ConvexProviderWithAuth client={emptyChatClient} useAuth={useFixtureAuth}>
      <ConvexQueryCacheProvider>
        <StreamStoreProvider>
          <main className='bg-background text-foreground flex min-h-dvh w-full'>
            {params.has('taskNavigation')
              ? <TaskNavigationFixture />
              : shellTheme
              ? <SessionThemeFixture />
              : params.has('createSession')
              ? (
                <LightboxProvider>
                  <CreateSessionFixture />
                </LightboxProvider>
              )
              : params.has('joinSession')
              ? (
                <>
                  <AvatarUrlProvider />
                  <JoinSessionButton />
                </>
              )
              : params.has('withNavigation')
              ? (
                <ChatSearchProvider>
                  <NotificationProvider>
                    <ChatSidebars className='min-w-0 flex-1'>{chat}</ChatSidebars>
                  </NotificationProvider>
                </ChatSearchProvider>
              )
              : chat}
          </main>
        </StreamStoreProvider>
      </ConvexQueryCacheProvider>
    </ConvexProviderWithAuth>
  )
}

const useFixtureAuth = () => ({
  isLoading: false,
  isAuthenticated: true,
  fetchAccessToken: async () => 'fixture-token',
})
