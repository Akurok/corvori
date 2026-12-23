import { AlertMessage, Dialog, ErrorBoundary, type FallbackProps, RippleButton, type RippleButtonProps } from '@/components/ui'
import { SettingsIcon } from '@/components/ui/icons'
import { useView } from '@/hooks/view'
import { extractErrorMessage } from '@/lib/errors'
import { lazyWithPrefetch, scheduleIdle } from '@/lib/lazy'
import { cn } from '@/lib/utils'
import { Suspense, useEffect, useState } from 'react'
import { USER_SETTINGS_DEFAULT_TAB, USER_SETTINGS_VIEW } from './user-settings-view'

const ChatSettingsDialog = lazyWithPrefetch(() =>
  import('./user-settings-dialog').then((mod) => ({ default: mod.ChatSettingsDialog }))
)

/** Warms the user settings chunk ahead of opening the dialog. */
export function prefetchUserSettingsDialog() {
  ChatSettingsDialog.prefetch()
}

export type ChatSettingsProps = RippleButtonProps

export function ChatSettingsButton({
  onClick,
  onPointerEnter,
  onFocus,
  className,
  ...props
}: ChatSettingsProps) {
  const view = useView(USER_SETTINGS_VIEW)

  return (
    <RippleButton
      {...props}
      variant='stealth'
      size='icon'
      aria-label='Settings'
      onPointerEnter={(event) => {
        onPointerEnter?.(event)
        prefetchUserSettingsDialog()
      }}
      onFocus={(event) => {
        onFocus?.(event)
        prefetchUserSettingsDialog()
      }}
      onClick={(event) => {
        onClick?.(event)
        if (!event.defaultPrevented) view.open(USER_SETTINGS_DEFAULT_TAB)
      }}
      className={cn(
        'text-muted-foreground hover:text-foreground rounded-full',
        className,
      )}
    >
      <SettingsIcon />
    </RippleButton>
  )
}

export function UserSettings() {
  const view = useView(USER_SETTINGS_VIEW)
  const [mounted, setMounted] = useState(view.active)

  useEffect(() => scheduleIdle(prefetchUserSettingsDialog), [])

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
