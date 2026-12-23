import { ChatSessionView } from '@/components/chat/chat-session-view'
import { MessageEditProvider } from '@/components/chat/messages/editor'
import { ChatSearchProvider } from '@/components/chat/search/chat-search-context'
import { SessionPermissionsSection } from '@/components/chat/sessions/session-permissions-section'
import { Toaster } from '@/components/ui/sonner'
import '@/globals.css'
import { AttachmentUrlProvider } from '@/hooks/chat/attachment-urls'
import { useAbortStream } from '@/hooks/chat/message-actions'
import { ChatMessagesProvider } from '@/hooks/chat/messages'
import { useSendMessage } from '@/hooks/chat/send'
import { useActiveSession, useActiveSessionId } from '@/hooks/chat/session'
import { StreamStoreProvider, useChatStatus } from '@/hooks/chat/stream'
import { useWorkspaceFileIndex } from '@/hooks/chat/workspace'
import { ConvexQueryCacheProvider } from 'convex-helpers/react/cache'
import { ConvexProvider } from 'convex/react'
import { useEffect, useSyncExternalStore } from 'react'
import { useLocation } from 'wouter'

import {
  approvalFixtureClient,
  approvalFixtureControls,
} from './subagent-approvals-client'

function View() {
  const session = useActiveSession()
  return (
    <ChatSessionView
      dockWidth="min(95%, 800px)"
      topPadding={80}
      status={useChatStatus()}
      error={null}
      onSubmit={useSendMessage()}
      onStop={useAbortStream()}
      onRunCommand={async () => {}}
      onContinueAgent={() => {}}
      hasActiveAgent={false}
      activeAgentName="Explore"
      onDeleteError={console.error}
      onDismissError={() => {}}
      fileIndex={useWorkspaceFileIndex(session?._id,
        new URLSearchParams(location.search).has('scopedMentions'))}
    />
  )
}

function Controls() {
  const [, navigate] = useLocation()
  const mutations = useSyncExternalStore(
    approvalFixtureControls.subscribe,
    approvalFixtureControls.getSnapshot,
  )
  useEffect(() => {
    window.addEventListener(
      'release-approvals',
      approvalFixtureControls.release,
    )
    return () =>
      window.removeEventListener(
        'release-approvals',
        approvalFixtureControls.release,
      )
  }, [])
  return (
    <div className="bg-background fixed top-0 z-30 flex gap-3 p-2">
      <button
        onClick={() => navigate('/?fixture=subagent-approvals&id=parent')}
      >
        View parent
      </button>
      <button onClick={() => navigate('/?fixture=subagent-approvals&id=child')}>
        View child
      </button>
      <button onClick={approvalFixtureControls.resolve}>
        Resolve approval
      </button>
      <button onClick={approvalFixtureControls.failNext}>
        Fail next approval
      </button>
      <button onClick={approvalFixtureControls.stopTyping}>Stop typing</button>
      <output data-testid="approval-mutations" className="sr-only">
        {mutations}
      </output>
    </div>
  )
}

function Session() {
  const sessionId = useActiveSessionId()
  const session = useActiveSession()
  const showPermissions = new URLSearchParams(location.search).has('sessionPermissions')
  return (
    <>
      <Controls />
      {showPermissions && session && (
        <aside className="bg-background fixed top-20 right-0 z-30 w-56">
          <SessionPermissionsSection sessionId={session._id} />
        </aside>
      )}
      <ChatMessagesProvider key={sessionId}>
        <StreamStoreProvider>
          <ChatSearchProvider>
            <MessageEditProvider onEdit={() => {}}>
              <View />
            </MessageEditProvider>
          </ChatSearchProvider>
        </StreamStoreProvider>
      </ChatMessagesProvider>
    </>
  )
}

/** Exercises the production chat view, picker, and optimistic updates together. */
export function SubagentApprovalsFixture() {
  return (
    <ConvexProvider client={approvalFixtureClient}>
      <ConvexQueryCacheProvider>
        <AttachmentUrlProvider />
        <Session />
        <Toaster />
      </ConvexQueryCacheProvider>
    </ConvexProvider>
  )
}
