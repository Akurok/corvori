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
            disabled={dirty}
            description={
              <>
                {info.network}
                {info.addresses.map(address => (
                  <span key={address} className='block select-text'>{address}</span>
                ))}
                {error}
              </>
            }
            onCheckedChange={setPending}
          />
          <ConfirmDialog
            open={pending !== undefined}
            onOpenChange={open => {
              if (!open) setPending(undefined)
            }}
            title={pending ? 'Allow network access?' : 'Turn off network access?'}
            description={pending
              ? 'All reachable IPv4 networks, including VPNs, can connect. HTTP traffic is unencrypted. Restarting disconnects clients.'
              : 'Restarting disconnects clients. Explicit host settings still apply.'}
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
