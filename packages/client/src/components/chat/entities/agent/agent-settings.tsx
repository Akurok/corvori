import { AlertMessage, Dialog, ErrorBoundary, type FallbackProps, RippleButton, type RippleButtonProps } from '@/components/ui'
import { BotIcon } from '@/components/ui/icons'
import { useAccountId } from '@/hooks/account-scope'
import { useEditingAgentId } from '@/hooks/chat'
import { useAgentEditorView, useOpenAgentEditor } from '@/hooks/chat/agent-editor'
import { setEditingAgentId } from '@/lib/chat/agent-editor-store'
import { extractErrorMessage } from '@/lib/errors'
import { cn } from '@/lib/utils'
import { lazy, Suspense, useState } from 'react'

const loadAgentSettingsDialog = () => import('./agent-settings-dialog')
const AgentSettingsDialog = lazy(() =>
  loadAgentSettingsDialog().then((mod) => ({ default: mod.AgentSettingsDialog }))
)

export function AgentSettings() {
  const view = useAgentEditorView()
  const agentId = useEditingAgentId()
  const [mounted, setMounted] = useState(view.active)

  if (view.active && !mounted) setMounted(true)
  if (!mounted) return null

  return (
    <ErrorBoundary
      resetKeys={[agentId]}
      fallback={(props) => <AgentSettingsFallback {...props} />}
    >
      <Suspense fallback={null}>
        <AgentSettingsDialog />
      </Suspense>
    </ErrorBoundary>
  )
}

function AgentSettingsFallback({ error }: FallbackProps) {
  const userId = useAccountId()
  const view = useAgentEditorView()

  return (
    <Dialog open={view.active} onOpenChange={(next) => !next && view.close()}>
      <Dialog.Content className='max-w-md'>
        <Dialog.Header>
          <Dialog.Title>Agents</Dialog.Title>
          <Dialog.Description>
            This agent&apos;s settings could not be loaded.
          </Dialog.Description>
        </Dialog.Header>
        <AlertMessage dismissible={false}>
          {extractErrorMessage(error)}
        </AlertMessage>
        <Dialog.Footer>
          <RippleButton
            variant='secondary'
            onClick={() => setEditingAgentId(userId, null)}
          >
            Choose another agent
          </RippleButton>
        </Dialog.Footer>
      </Dialog.Content>
    </Dialog>
  )
}

export function ManageAgentsButton({
  collapsed = false,
  onClick,
  onPointerEnter,
  onFocus,
  ...props
}: RippleButtonProps & {
  collapsed?: boolean
}) {
  const openAgentEditor = useOpenAgentEditor()

  return (
    <RippleButton
      {...props}
      variant='stealth'
      size={!collapsed ? 'default' : 'icon'}
      onPointerEnter={(event) => {
        onPointerEnter?.(event)
        void loadAgentSettingsDialog()
      }}
      onFocus={(event) => {
        onFocus?.(event)
        void loadAgentSettingsDialog()
      }}
      onClick={(e) => {
        onClick?.(e)
        openAgentEditor()
      }}
      aria-label='Manage agents'
      className={cn(
        'text-muted-foreground rounded-full',
        !collapsed
          && 'focus-visible:border-ring h-11 w-full justify-center font-bold focus-visible:border focus-visible:ring-0',
      )}
    >
      <BotIcon />
      {!collapsed && <span>Agents</span>}
    </RippleButton>
  )
}
