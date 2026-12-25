import { ChatSession } from '@/components/chat/chat-session'
import { ChatComposer } from '@/components/chat/composer/chat-composer'
import { useVisibleNotificationSession } from '@/components/chat/notifications/notification-provider'
import { AgentCombobox } from '@/components/chat/sessions/agent-combobox'
import { Combobox } from '@/components/ui/combobox'
import { BotIcon, XIcon } from '@/components/ui/icons'
import { RippleButton } from '@/components/ui/ripple-button'
import { useActiveAgent, useOwnedAgents } from '@/hooks/chat/agent'
import { useSendMessage } from '@/hooks/chat/send'
import { SessionScope } from '@/hooks/chat/session'
import { sessionPath } from '@/lib/chat/paths'
import type { PendingMessage } from '@/lib/chat/types'
import { toastError } from '@/lib/notifications'
import { api } from '@cv/convex/_generated/api'
import type { Id } from '@cv/convex/_generated/dataModel'
import { useMutation } from 'convex/react'
import { useMemo, useState } from 'react'
import { Link } from 'wouter'
import { Suggestions } from './suggestions'
import type { Details, PageId } from './types'

type Props = { data: Details; close: () => void }

type FirstMessage = { sessionId: Id<'sessions'>; message: PendingMessage }

function PanelHeader({ name, close }: { name?: string; close: () => void }) {
  return (
    <header className='flex shrink-0 items-center gap-3 px-4 py-3'>
      <div className='grid size-10 place-items-center rounded-full border'>
        <BotIcon />
      </div>
      <strong className='flex-1 truncate'>{name || 'Assistant'}</strong>
      <RippleButton
        variant='stealth'
        size='icon-sm'
        aria-label='Close agent'
        onClick={close}
      >
        <XIcon />
      </RippleButton>
    </header>
  )
}

function Review(
  { documentId, sessionId }: { documentId: PageId; sessionId: Id<'sessions'> },
) {
  const send = useSendMessage()
  return (
    <div className='mx-4 mt-4 flex flex-col gap-4'>
      <Suggestions
        documentId={documentId}
        regenerate={content => {
          void send({ content, files: [] })
            .catch(error => toastError(error, 'Unable to request another edit'))
        }}
      />
      <Link className='text-muted-foreground text-xs' href={sessionPath(sessionId)}>
        Open conversation
      </Link>
    </div>
  )
}

type ConversationProps = {
  documentId: PageId
  sessionId: Id<'sessions'>
  pending: PendingMessage | null
  started: () => void
  close: () => void
}

function Conversation(
  { documentId, sessionId, pending, started, close }: ConversationProps,
) {
  const active = useActiveAgent()
  return (
    <>
      <PanelHeader name={active?.name} close={close} />
      <ChatSession
        sessionId={sessionId}
        pendingMessage={pending}
        onPendingStarted={started}
        activeAgentName={active?.name}
        panelFooter={<Review documentId={documentId} sessionId={sessionId} />}
      />
    </>
  )
}

function StartConversation(
  { data, close, onFirst }: Props & { onFirst: (first: FirstMessage) => void },
) {
  const documentId = data.page._id
  const begin = useMutation(api.documents.conversation)
  const [choice, select] = useState<Id<'agents'> | null>()
  const id = choice === undefined ? data.effectiveAgent : choice ?? undefined
  const agents = useOwnedAgents() ?? []
  const active = agents.find(agent => agent._id === id)
  async function submit(message: PendingMessage) {
    const sessionId = await begin({ documentId, agentId: choice })
    onFirst({ sessionId, message })
  }
  return (
    <>
      <PanelHeader name={active?.name} close={close} />
      <div className='min-h-0 flex-1 space-y-4 overflow-auto px-4'>
        <Suggestions
          documentId={documentId}
          regenerate={content => {
            void submit({ content, files: [] })
              .catch(error => toastError(error, 'Unable to request another edit'))
          }}
        />
      </div>
      <div className='mx-3 mt-auto mb-6'>
        <ChatComposer
          draftKey={'document:' + documentId}
          onSubmit={submit}
          activeAgentName={active?.name}
          status='ready'
          allowAttachmentEmbedding={!!id}
          focusOnMount={false}
          hideTokenWidget
          fileDropDisabled
          restoreFailedDraft
          startContent={
            <AgentCombobox
              agents={agents.map(({ _id, name, avatarId }) => ({
                id: _id,
                name,
                avatarId,
              }))}
              value={id}
              onValueChange={value =>
                select(agents.find(a => a._id === value)?._id ?? null)}
              trigger={
                <Combobox.Trigger aria-label='Select agent'>
                  {active?.name ?? 'Select agent'}
                </Combobox.Trigger>
              }
            />
          }
        />
      </div>
    </>
  )
}

type PanelProps = Props & { beforeSend: () => Promise<void>; visible: boolean }

export default function AgentPanel({ data, close, beforeSend, visible }: PanelProps) {
  const [first, setFirst] = useState<FirstMessage>()
  const { sessionId, _id } = data.page
  useVisibleNotificationSession(visible ? sessionId : undefined)
  const scope = useMemo(() => sessionId && { sessionId, beforeSend }, [
    sessionId,
    beforeSend,
  ])
  if (!sessionId || !scope) {
    return <StartConversation data={data} close={close} onFirst={setFirst} />
  }
  return (
    <SessionScope value={scope}>
      <Conversation
        key={sessionId}
        documentId={_id}
        sessionId={sessionId}
        pending={first?.sessionId === sessionId ? first.message : null}
        started={() => setFirst(undefined)}
        close={close}
      />
    </SessionScope>
  )
}
