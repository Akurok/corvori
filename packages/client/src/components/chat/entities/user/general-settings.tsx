import { ConfirmDialog, RippleButton, SettingsList } from '@/components/ui'
import { setUpdateCheck } from '@/lib/chat/update-store'
import type { DesktopInfo, Preferences } from '@cv/core/desktop'
import { useEffect, useState } from 'react'

export function GeneralSettings({ dirty }: { dirty: boolean }) {
  const [info, setInfo] = useState<DesktopInfo>()
  const [pending, setPending] = useState<boolean>()
  const [status, setStatus] = useState('')
  const [checking, setChecking] = useState(false)
  const desktop = window.corvori!
  const report = (error: unknown) =>
    setStatus(error instanceof Error ? error.message : 'Desktop operation failed.')
  useEffect(() => {
    void desktop.info().then(setInfo).catch(report)
  }, [desktop])

  async function change(key: keyof Preferences, value: boolean) {
    await desktop.preference(key, value)
    setInfo(await desktop.info())
  }

  async function check() {
    setChecking(true)
    setStatus('Checking…')
    try {
      const result = await desktop.check()
      setUpdateCheck(result)
      setStatus(
        result.available ? 'Version ' + result.latest + ' available' : 'Up to date',
      )
      if (result.available) await desktop.update()
    } catch {
      setStatus('Could not check for updates. Check your connection and retry.')
    } finally {
      setChecking(false)
    }
  }

  if (!info) return <p role='status'>{status || 'Loading…'}</p>
  const toggle = (key: keyof Preferences, label: string) => (
    <SettingsList.Switch
      label={label}
      checked={info[key]}
      onCheckedChange={value => void change(key, value).catch(report)}
    />
  )
  return (
    <SettingsList>
      {toggle('tray', 'Minimize to tray on close')}
      {toggle('login', 'Launch at system startup')}
      {toggle('minimized', 'Start minimized')}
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
          </>
        }
        onCheckedChange={setPending}
      />
      <SettingsList.Item
        label='Server'
        description={dirty
          ? 'Save or discard changes before switching or restarting.'
          : 'Using this computer'}
      >
        <RippleButton
          type='button'
          disabled={dirty}
          onClick={() => void desktop.changeServer().catch(report)}
        >
          Change server
        </RippleButton>
      </SettingsList.Item>
      <SettingsList.Item
        label='Data directory'
        description={<span className='break-all select-text'>{info.dataDir}</span>}
      >
        <RippleButton type='button' onClick={() => void desktop.folder().catch(report)}>
          Open folder
        </RippleButton>
      </SettingsList.Item>
      <SettingsList.Item
        label={'Corvori Desktop ' + info.version}
        description={<span role='status'>{status}</span>}
      >
        <RippleButton
          type='button'
          disabled={checking || dirty}
          onClick={() => void check()}
        >
          Check for updates
        </RippleButton>
      </SettingsList.Item>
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
          if (pending !== undefined) void change('lanEnabled', pending).catch(report)
          setPending(undefined)
        }}
      />
    </SettingsList>
  )
}
