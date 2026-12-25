import { LoadingIndicator } from '@/components/ui/loading-indicator'
import { RippleButton } from '@/components/ui/ripple-button'
import { SettingsCollapsible } from '@/components/ui/settings-collapsible'
import { SettingsList } from '@/components/ui/settings-list'
import { extractErrorMessage } from '@/lib/errors'
import { APP_NAME } from '@cv/core/const'
import type { DesktopInfo, Preferences, UpdateStatus } from '@cv/core/desktop'
import { type ComponentProps, type ReactNode, useCallback, useEffect, useState } from 'react'

type DesktopPreferencesProps = {
  variant?: ComponentProps<typeof SettingsList>['variant']
  dirty?: boolean
  onUpdateCheck?: (result: UpdateStatus) => void
  networkSettings?: (
    info: DesktopInfo,
    setSharing: (enabled: boolean) => void,
    error: ReactNode,
  ) => ReactNode
}

const toggles = [
  ['tray', 'Minimize to tray on close'],
  ['login', 'Launch at system startup'],
  ['minimized', 'Start minimized'],
] as const

export function DesktopPreferences({
  variant = 'default',
  dirty = false,
  onUpdateCheck,
  networkSettings,
}: DesktopPreferencesProps) {
  const actions = useDesktopPreferences(onUpdateCheck)
  const { info, errors, change } = actions
  const loadError = actionError(errors.info)
  if (!info) {
    return loadError ?? (
      <div className='flex justify-center py-6'>
        <LoadingIndicator size={36} />
      </div>
    )
  }

  return (
    <div className='flex flex-col gap-2'>
      {loadError}
      <SettingsList variant={variant} className='*:py-2'>
        {toggles.map(([key, label]) => (
          <SettingsList.Switch
            key={key}
            label={label}
            description={actionError(errors[key])}
            checked={info[key]}
            onCheckedChange={value => void change(key, value)}
          />
        ))}
        <SettingsList.Switch
          label='Use native window decorations'
          disabled={dirty}
          description={actionError(errors.nativeDecorations)
            ?? (dirty
              ? 'Save or discard changes before changing window decorations.'
              : 'Use your system titlebar and window borders.')}
          checked={info.nativeDecorations}
          onCheckedChange={value => void change('nativeDecorations', value)}
        />
        {networkSettings?.(
          info,
          enabled => void change('lanEnabled', enabled),
          actionError(errors.lanEnabled),
        )}
        <DesktopActions info={info} dirty={dirty} actions={actions} />
      </SettingsList>
      <DataDirectory
        path={info.dataDir}
        onOpen={actions.openFolder}
        className={variant === 'default' ? 'mx-auto mt-1 w-[calc(100%-2rem)]' : undefined}
      />
      {actionError(errors.folder)}
    </div>
  )
}

function actionError(message?: string) {
  if (!message) return null
  return (
    <span role='alert' className='text-destructive block text-sm wrap-anywhere'>
      {message}
    </span>
  )
}

type DesktopActionsProps = {
  info: DesktopInfo
  dirty: boolean
  actions: ReturnType<typeof useDesktopPreferences>
}

function DesktopActions({ info, dirty, actions }: DesktopActionsProps) {
  const server = dirty
    ? 'Save or discard changes before switching or restarting.'
    : info.isLocal && 'Using this computer'
  return (
    <>
      <SettingsList.Item
        unclickable
        label='Server'
        description={actionError(actions.errors.server) ?? server}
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
        label={`${APP_NAME} Desktop ${info.version}`}
        description={
          <span role='status' className='wrap-anywhere'>{actions.updateStatus}</span>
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

type DataDirectoryProps = {
  path: string
  onOpen: () => void
  className?: string
}

function DataDirectory({ path, onOpen, className }: DataDirectoryProps) {
  return (
    <SettingsCollapsible
      label='Data directory'
      labelClassName='text-sm font-medium'
      className={className}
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

type DesktopAction = keyof Preferences | 'info' | 'folder' | 'server'

function useDesktopPreferences(onUpdateCheck: DesktopPreferencesProps['onUpdateCheck']) {
  const desktop = window.corvori!
  const [info, setInfo] = useState<DesktopInfo>()
  const [errors, setErrors] = useState<Partial<Record<DesktopAction, string>>>({})
  const updates = useUpdateCheck(onUpdateCheck)

  const track = useCallback((key: DesktopAction, task: Promise<void>) => {
    return task.then(
      () =>
        setErrors(current => current[key] ? { ...current, [key]: undefined } : current),
      error => {
        const message = extractErrorMessage(error, 'Desktop operation failed.')
          .replace(/^Error invoking remote method 'desktop': (?:Error: )?/, '')
        setErrors(current => ({ ...current, [key]: message }))
      },
    )
  }, [])

  const refresh = useCallback(() => {
    return track('info', desktop.info().then(setInfo))
  }, [desktop, track])

  useEffect(() => {
    // The other window can change preferences while this one is hidden.
    void refresh()
    window.addEventListener('focus', refresh)
    return () => window.removeEventListener('focus', refresh)
  }, [refresh])

  function change(key: keyof Preferences, value: boolean) {
    return track(key, desktop.preference(key, value).then(refresh))
  }

  return {
    info,
    errors,
    change,
    changeServer: () => void track('server', desktop.changeServer()),
    openFolder: () => void track('folder', desktop.folder()),
    ...updates,
  }
}

function useUpdateCheck(onUpdateCheck: DesktopPreferencesProps['onUpdateCheck']) {
  const desktop = window.corvori!
  const [updateStatus, setUpdateStatus] = useState('')
  const [checking, setChecking] = useState(false)

  async function check() {
    setChecking(true)
    setUpdateStatus('Checking…')
    try {
      const result = await desktop.check()
      onUpdateCheck?.(result)
      setUpdateStatus(
        result.available ? 'Version ' + result.latest + ' available' : 'Up to date',
      )
      if (result.available) await desktop.update()
    } catch {
      setUpdateStatus('Could not check for updates. Check your connection and retry.')
    } finally {
      setChecking(false)
    }
  }

  return { updateStatus, checking, check }
}
