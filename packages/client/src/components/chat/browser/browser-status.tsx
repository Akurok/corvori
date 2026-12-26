import { AlertCircleIcon, DownloadIcon, GlobeIcon, RefreshCwIcon, TriangleAlertIcon } from '@/components/ui/icons'
import { LoadingButton } from '@/components/ui/loading-button'
import { LoadingIndicator } from '@/components/ui/loading-indicator'
import { RippleButton } from '@/components/ui/ripple-button'
import { cn } from '@/lib/utils'
import type { BrowserState } from '@cv/core/browser'
import type { ReactNode } from 'react'

type StatusCardProps = {
  icon: ReactNode
  tone?: 'neutral' | 'error'
  title?: string
  message: ReactNode
  alert?: boolean
  action?: ReactNode
}

function StatusCard(
  { icon, tone = 'neutral', title, message, alert, action }: StatusCardProps,
) {
  return (
    <div className='flex max-w-sm flex-col items-center gap-3 p-6 text-center'>
      <div
        className={cn(
          'flex size-11 items-center justify-center rounded-full',
          tone === 'error'
            ? 'bg-destructive/10 text-destructive'
            : 'bg-m3-surface-container-high text-muted-foreground',
        )}
      >
        {icon}
      </div>
      <div className='flex flex-col gap-1'>
        {title && <h3 className='text-foreground text-sm font-medium'>{title}</h3>}
        <p
          role={alert ? 'alert' : undefined}
          className='text-muted-foreground text-sm leading-relaxed wrap-anywhere'
        >
          {message}
        </p>
      </div>
      {action && <div className='mt-1'>{action}</div>}
    </div>
  )
}

type PendingOriginBannerProps = {
  origin: string
  onDismiss: () => void
  onAllow: () => void
}

/** Prompt the active controller before navigating to a blocked origin. */
export function PendingOriginBanner(
  { origin, onDismiss, onAllow }: PendingOriginBannerProps,
) {
  return (
    <div className='bg-m3-surface-container-high border-border/50 flex flex-wrap items-center gap-2 rounded-xl border px-3 py-2 text-sm'>
      <div className='flex min-w-44 flex-1 items-center gap-2'>
        <GlobeIcon className='text-muted-foreground size-4 shrink-0' />
        <span className='min-w-0 wrap-anywhere'>
          Open <span className='font-medium'>{origin}</span>?
        </span>
      </div>
      <div className='ml-auto flex shrink-0 items-center gap-1.5'>
        <RippleButton size='sm' variant='stealth' onClick={onDismiss}>
          Cancel
        </RippleButton>
        <RippleButton size='sm' onClick={onAllow}>
          Open once
        </RippleButton>
      </div>
    </div>
  )
}

type SetupStatusProps = {
  canInstall: boolean
  installing?: boolean
  onInstall: () => void
}

function SetupStatus({ canInstall, installing, onInstall }: SetupStatusProps) {
  const message = canInstall
    ? 'Install Chromium to open pages in the built-in browser.'
    : installing
    ? 'Chromium is being installed. This page will be ready shortly.'
    : 'Ask an administrator to install Chromium to use the built-in browser.'
  const action = canInstall
    ? (
      <LoadingButton loading={installing} onClick={onInstall}>
        {!installing && <DownloadIcon className='size-4' />}
        {installing ? 'Installing Chromium…' : 'Install Chromium'}
      </LoadingButton>
    )
    : installing
    ? <LoadingIndicator size={32} />
    : undefined

  return (
    <StatusCard
      icon={<DownloadIcon className='size-5' />}
      title='Chromium is required'
      message={message}
      action={action}
    />
  )
}

type ReloadButtonProps = {
  label: string
  onReload: () => void
}

function ReloadButton({ label, onReload }: ReloadButtonProps) {
  return (
    <RippleButton size='sm' variant='outline' onClick={onReload}>
      <RefreshCwIcon className='size-3.5' />
      {label}
    </RippleButton>
  )
}

type BrowserViewportStatusProps = {
  state: BrowserState
  active: boolean
  admin: boolean
  onInstall: () => void
  onReload: () => void
}

/** Render centered status UI when the browser viewport cannot display a live page. */
export function BrowserViewportStatus({
  state,
  active,
  admin,
  onInstall,
  onReload,
}: BrowserViewportStatusProps) {
  if (state.setup) {
    return (
      <SetupStatus
        canInstall={active && admin}
        installing={state.installing}
        onInstall={onInstall}
      />
    )
  }
  if (state.crashed) {
    return (
      <StatusCard
        tone='error'
        icon={<TriangleAlertIcon className='size-5' />}
        title='Browser tab stopped'
        message='Browser stopped. Reload this tab to retry.'
        alert
        action={active && state.url && (
          <ReloadButton label='Reload tab' onReload={onReload} />
        )}
      />
    )
  }
  if (state.navigationError) {
    return (
      <StatusCard
        tone='error'
        icon={<AlertCircleIcon className='size-5' />}
        title='Unable to load page'
        message={state.navigationError}
        alert
        action={active && state.url && (
          <ReloadButton label='Try again' onReload={onReload} />
        )}
      />
    )
  }
  if (state.sleeping) {
    return active
      ? <LoadingIndicator size={36} />
      : (
        <StatusCard
          icon={<GlobeIcon className='size-5' />}
          message='Waiting for this page to open.'
        />
      )
  }
  return null
}

/** Empty-state header shown above the address bar on a new browser tab. */
export function NewTabIntro() {
  return (
    <div className='flex max-w-sm flex-col items-center gap-2 text-center'>
      <div className='bg-m3-surface-container-high text-muted-foreground flex size-11 items-center justify-center rounded-full'>
        <GlobeIcon className='size-5' />
      </div>
      <div className='flex flex-col gap-0.5'>
        <h3 className='text-foreground text-sm font-medium'>Open a page</h3>
        <p className='text-muted-foreground text-xs'>
          Enter a URL to browse alongside this session.
        </p>
      </div>
    </div>
  )
}
