import { AlertMessage, Dialog, ErrorBoundary, type FallbackProps, RippleButton, type RippleButtonProps } from '@/components/ui'
import { SettingsIcon } from '@/components/ui/icons'
import { useView } from '@/hooks/view'
import { extractErrorMessage } from '@/lib/errors'
import { cn } from '@/lib/utils'
import { lazy, Suspense, useState } from 'react'

/** `?view=` segment owned by user settings; its value is the active tab. */
const USER_SETTINGS_VIEW = 'settings'
const USER_SETTINGS_DEFAULT_TAB = 'user'

const loadUserSettingsDialog = () => import('./user-settings-dialog')
const ChatSettingsDialog = lazy(() =>
  loadUserSettingsDialog().then((mod) => ({ default: mod.ChatSettingsDialog }))
)

export type ChatSettingsProps = RippleButtonProps & {
  collapsed?: boolean
}

export function ChatSettingsButton({
  collapsed = false,
  onClick,
  onPointerEnter,
  onFocus,
  ...props
}: ChatSettingsProps) {
  const view = useView(USER_SETTINGS_VIEW)

  return (
    <RippleButton
      {...props}
      variant='stealth'
      size={!collapsed ? 'default' : 'icon'}
      aria-label='Settings'
      onPointerEnter={(event) => {
        onPointerEnter?.(event)
        void loadUserSettingsDialog()
      }}
      onFocus={(event) => {
        onFocus?.(event)
        void loadUserSettingsDialog()
      }}
      onClick={(event) => {
        onClick?.(event)
        if (!event.defaultPrevented) view.open(USER_SETTINGS_DEFAULT_TAB)
      }}
      className={cn(
        'text-muted-foreground rounded-full',
        !collapsed
          && 'focus-visible:border-ring h-11 w-full justify-center font-bold focus-visible:border focus-visible:ring-0',
      )}
    >
      <SettingsIcon />
      {!collapsed && <span>Settings</span>}
    </RippleButton>
  )
}

export function UserSettings() {
  const view = useView(USER_SETTINGS_VIEW)
  const [mounted, setMounted] = useState(view.active)

  if (view.active && !mounted) setMounted(true)
  if (!mounted) return null

  return (
    <ErrorBoundary
      fallback={(fallback) => <ChatSettingsFallback {...fallback} />}
    >
      <Suspense fallback={null}>
        <ChatSettingsDialog />
      </Suspense>
    </ErrorBoundary>
  )
}

function ChatSettingsFallback({ error }: FallbackProps) {
  const view = useView(USER_SETTINGS_VIEW)

  return (
    <Dialog open={view.active} onOpenChange={(next) => !next && view.close()}>
      <Dialog.Content className='max-w-md'>
        <Dialog.Header>
          <Dialog.Title>Settings</Dialog.Title>
          <Dialog.Description>
            Your settings could not be loaded.
          </Dialog.Description>
        </Dialog.Header>
        <AlertMessage dismissible={false}>
          {extractErrorMessage(error)}
        </AlertMessage>
      </Dialog.Content>
    </Dialog>
  )
}
