import { DesktopPreferences } from '@/components/desktop-preferences'
import { ConfirmDialog } from '@/components/ui/confirm-dialog'
import { SettingsList } from '@/components/ui/settings-list'
import { setUpdateCheck } from '@/lib/chat/update-store'
import { useState } from 'react'

export function GeneralSettings({ dirty }: { dirty: boolean }) {
  const [pending, setPending] = useState<boolean>()

  return (
    <DesktopPreferences
      dirty={dirty}
      onUpdateCheck={setUpdateCheck}
      networkSettings={(info, setSharing, error) => (
        <>
          <SettingsList.Switch
            label='Allow access from other devices'
            checked={info.lanEnabled}
            disabled={dirty || info.publicDeployment}
            description={(error
              ?? (info.publicDeployment && 'Disabled by public deployment settings.'))
              || 'Whether other devices on the network can reach this instance.'}
            onCheckedChange={setPending}
          />
          <ConfirmDialog
            open={pending !== undefined}
            onOpenChange={open => {
              if (!open) setPending(undefined)
            }}
            title={pending ? 'Allow network access?' : 'Turn off network access?'}
            description={pending
              ? 'A restart is required. Traffic will be unencrypted and sensitive data could be exposed to anyone intercepting it.'
              : 'A restart is required.'}
            cancelText='Cancel'
            confirmText='Restart'
            onConfirm={() => {
              if (pending !== undefined) setSharing(pending)
              setPending(undefined)
            }}
          />
        </>
      )}
    />
  )
}
