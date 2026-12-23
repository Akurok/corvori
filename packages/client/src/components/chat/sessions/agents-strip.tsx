import { prefetchAgentSettingsDialog } from '@/components/chat/entities/agent/agent-settings'
import { Button, ContextMenu, QuickTooltip } from '@/components/ui'
import { PencilIcon, ReplyIcon, Unlink2Icon } from '@/components/ui/icons'
import { useAccountId } from '@/hooks/account-scope'
import { useActiveSession, useLinkedAgents, useOpenAgentEditor } from '@/hooks/chat'
import { useActivateAgent, useContinueAgent, useUnlinkAgent } from '@/hooks/chat/participants'
import { setEditingAgentId } from '@/lib/chat/agent-editor-store'
import { cn } from '@/lib/utils'

import { SessionAvatar } from './session-avatar'

export function AgentsStrip({
  className,
  ...props
}: React.ComponentProps<'div'>) {
  const userId = useAccountId()
  const session = useActiveSession()
  const linked = useLinkedAgents()
  const activate = useActivateAgent()
  const continueAgent = useContinueAgent()
  const unlink = useUnlinkAgent()
  const openAgentEditor = useOpenAgentEditor()

  return (
    <div className={cn('flex flex-col gap-4', className)} {...props}>
      {linked.map((agent) => (
        <ContextMenu key={agent._id}>
          <ContextMenu.Trigger>
            <QuickTooltip text={agent.name} side='left' longPress={false}>
              <Button
                variant='plain'
                size='icon'
                aria-label={`${
                  session?.activeAgentId === agent._id
                    ? 'Deactivate'
                    : 'Activate'
                } ${agent.name}`}
                onClick={() => void activate(agent._id)}
              >
                <SessionAvatar
                  avatarId={agent.avatarId}
                  className={cn(
                    'size-11 border-2 border-transparent opacity-60 hover:opacity-100 focus-visible:opacity-80',
                    session?.activeAgentId === agent._id
                      && 'border-ring/80 opacity-100 focus-visible:opacity-100',
                  )}
                />
              </Button>
            </QuickTooltip>
          </ContextMenu.Trigger>
          <ContextMenu.Content>
            <ContextMenu.Item onSelect={() => void continueAgent(agent._id)}>
              <ReplyIcon />
              Continue
            </ContextMenu.Item>
            <ContextMenu.Item
              onPreviewChange={(active) => {
                if (active) prefetchAgentSettingsDialog()
              }}
              onSelect={() => {
                setEditingAgentId(userId, agent._id)
                openAgentEditor()
              }}
            >
              <PencilIcon />
              Edit
            </ContextMenu.Item>
            <ContextMenu.Item onSelect={() => void unlink(agent._id)}>
              <Unlink2Icon />
              Unlink
            </ContextMenu.Item>
          </ContextMenu.Content>
        </ContextMenu>
      ))}
    </div>
  )
}
