import { RippleButton } from '@/components/ui/ripple-button'
import { SettingsCollapsible } from '@/components/ui/settings-collapsible'
import { SettingsList } from '@/components/ui/settings-list'
import { extractErrorMessage } from '@/lib/errors'
import type { DesktopInfo, Preferences, UpdateStatus } from '@cv/core/desktop'
import { type ComponentProps, type ReactNode, useEffect, useState } from 'react'

type DesktopPreferencesProps = {
  variant?: ComponentProps<typeof SettingsList>['variant']
  dirty?: boolean
  onUpdateCheck?: (result: UpdateStatus) => void
  networkSettings?: (
    info: DesktopInfo,
    setSharing: (enabled: boolean) => void,
  ) => ReactNode
}

const toggles = [
  ['tray', 'Minimize to tray on close'],
  ['login', 'Launch at system startup'],
  ['minimized', 'Start minimized'],
] as const

export function DesktopPreferences({
  variant,
  dirty = false,
  onUpdateCheck,
  networkSettings,
}: DesktopPreferencesProps) {
  const actions = useDesktopPreferences(onUpdateCheck)
  const { info, status, change } = actions
  if (!info) return <p role='status'>{status || 'Loading…'}</p>

  return (
    <div className='flex flex-col gap-2'>
      <SettingsList variant={variant} className='*:py-2'>
        {toggles.map(([key, label]) => (
          <SettingsList.Switch
            key={key}
            label={label}
            checked={info[key]}
            onCheckedChange={value => void change(key, value)}
          />
        ))}
        {networkSettings?.(info, enabled => void change('lanEnabled', enabled))}
        <DesktopActions info={info} dirty={dirty} actions={actions} />
      </SettingsList>
      <DataDirectory path={info.dataDir} onOpen={actions.openFolder} />
    </div>
  )
}

type DesktopActionsProps = {
  info: DesktopInfo
  dirty: boolean
  actions: ReturnType<typeof useDesktopPreferences>
}

function DesktopActions({ info, dirty, actions }: DesktopActionsProps) {
  return (
    <>
      <SettingsList.Item
        unclickable
        label='Server'
        description={dirty
          ? 'Save or discard changes before switching or restarting.'
          : info.network && 'Using this computer'}
      >
        <RippleButton
          variant='surface'
          disabled={dirty}
          onClick={actions.changeServer}
        >
          Change server
        </RippleButton>
      </SettingsList.Item>
      <SettingsList.Item
        unclickable
        label={'Corvori Desktop ' + info.version}
        description={
          <span role='status' className='wrap-anywhere'>{actions.status}</span>
        }
      >
        <RippleButton
          variant='surface'
          disabled={actions.checking || dirty}
          onClick={actions.check}
        >
          Check for updates
        </RippleButton>
      </SettingsList.Item>
    </>
  )
}

type DataDirectoryProps = { path: string; onOpen: () => void }

function DataDirectory({ path, onOpen }: DataDirectoryProps) {
  return (
    <SettingsCollapsible
      label='Data directory'
      labelClassName='text-sm font-medium'
      actions={
        <RippleButton
          variant='surface'
          size='sm'
          onClick={onOpen}
        >
          Open folder
        </RippleButton>
      }
    >
      <p className='text-muted-foreground pb-1 text-sm break-all select-text'>
        {path}
      </p>
    </SettingsCollapsible>
  )
}

function useDesktopPreferences(onUpdateCheck: DesktopPreferencesProps['onUpdateCheck']) {
  const desktop = window.corvori!
  const [info, setInfo] = useState<DesktopInfo>()
  const [status, setStatus] = useState('')
  const [checking, setChecking] = useState(false)

  function report(error: unknown) {
    setStatus(extractErrorMessage(error, 'Desktop operation failed.'))
  }

  useEffect(() => {
    // The other window can change preferences while this one is hidden.
    const refresh = () => void desktop.info().then(setInfo).catch(report)
    refresh()
    window.addEventListener('focus', refresh)
    return () => window.removeEventListener('focus', refresh)
  }, [desktop])

  async function change(key: keyof Preferences, value: boolean) {
    setStatus('')
    try {
      await desktop.preference(key, value)
      setInfo(await desktop.info())
    } catch (error) {
      report(error)
    }
  }

  async function check() {
    setChecking(true)
    setStatus('Checking…')
    try {
      const result = await desktop.check()
      onUpdateCheck?.(result)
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

  return {
    info,
    status,
    checking,
    change,
    check,
    changeServer: () => void desktop.changeServer().catch(report),
    openFolder: () => void desktop.folder().catch(report),
  }
}
