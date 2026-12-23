import { AlertMessage, Dialog, ErrorBoundary, type FallbackProps, RippleButton, type RippleButtonProps } from '@/components/ui'
import { BotIcon } from '@/components/ui/icons'
import { useAccountId } from '@/hooks/account-scope'
import { useEditingAgentId } from '@/hooks/chat'
import { useAgentEditorView, useOpenAgentEditor } from '@/hooks/chat/agent-editor'
import { setEditingAgentId } from '@/lib/chat/agent-editor-store'
import { extractErrorMessage } from '@/lib/errors'
import { lazyWithPrefetch, scheduleIdle } from '@/lib/lazy'
import { cn } from '@/lib/utils'
import { Suspense, useEffect, useState } from 'react'

const AgentSettingsDialog = lazyWithPrefetch(() =>
  import('./agent-settings-dialog').then((mod) => ({ default: mod.AgentSettingsDialog }))
)

/** Warms the agent settings chunk ahead of opening the dialog. */
export function prefetchAgentSettingsDialog() {
  AgentSettingsDialog.prefetch()
}

export function AgentSettings() {
  const view = useAgentEditorView()
  const agentId = useEditingAgentId()
  const [mounted, setMounted] = useState(view.active)

  useEffect(() => scheduleIdle(prefetchAgentSettingsDialog), [])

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
  onClick,
  onPointerEnter,
  onFocus,
  className,
  ...props
}: RippleButtonProps) {
  const openAgentEditor = useOpenAgentEditor()

  return (
    <RippleButton
      {...props}
      variant='stealth'
      size='icon'
      onPointerEnter={(event) => {
        onPointerEnter?.(event)
        prefetchAgentSettingsDialog()
      }}
      onFocus={(event) => {
        onFocus?.(event)
        prefetchAgentSettingsDialog()
      }}
      onClick={(e) => {
        onClick?.(e)
        openAgentEditor()
      }}
      aria-label='Manage agents'
      className={cn(
        'text-muted-foreground hover:text-foreground rounded-full',
        className,
      )}
    >
      <BotIcon />
    </RippleButton>
  )
}
