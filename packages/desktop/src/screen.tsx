import { AlertMessage } from '@/components/ui/alert-message'
import { SettingsIcon } from '@/components/ui/icons'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { LoadingIndicator } from '@/components/ui/loading-indicator'
import { RippleButton } from '@/components/ui/ripple-button'
import '@/globals.css'
import { installTitlebar } from '@/lib/desktop-titlebar'
import { extractErrorMessage } from '@/lib/errors'
import { lazy, Suspense } from 'react'
import { createRoot } from 'react-dom/client'
import type { LauncherState } from './launcher'

const DesktopPreferences = lazy(async () => {
  const { DesktopPreferences } = await import('@/components/desktop-preferences')
  return { default: DesktopPreferences }
})

const host = window.launcher
const root = createRoot(document.getElementById('root')!)
const theme = matchMedia('(prefers-color-scheme: dark)')
const applyTheme = () => document.documentElement.classList.toggle('dark', theme.matches)
applyTheme()
installTitlebar()
theme.addEventListener('change', applyTheme)

type ScreenProps = { state: LauncherState }

function ServerChoice({ state }: ScreenProps) {
  const localLabel = state.recovery
    ? 'Retry with sharing off'
    : state.message
    ? 'Retry on this computer'
    : 'Use this computer'

  function connect(event: React.SubmitEvent<HTMLFormElement>) {
    event.preventDefault()
    const address = new FormData(event.currentTarget).get('address')
    if (typeof address === 'string') void host.connect(address)
  }

  return (
    <section id='choice' className='flex flex-col gap-5'>
      <RippleButton id='local' onClick={() => void host.connect()}>
        {localLabel}
      </RippleButton>
      <form className='flex flex-col gap-3' onSubmit={connect}>
        <Label htmlFor='address' className='px-1'>Server address</Label>
        <Input
          id='address'
          name='address'
          type='url'
          variant='outline'
          required
          placeholder='https://app.example.com'
          autoComplete='off'
          defaultValue={state.destination}
        />
        <RippleButton id='connect' type='submit' variant='surface'>
          {state.destination ? 'Connect to server again' : 'Connect to a server'}
        </RippleButton>
      </form>
    </section>
  )
}

function Heading({ state }: ScreenProps) {
  const { stage, settings, message } = state
  return (
    <header className='flex flex-col items-center gap-2 text-center'>
      {stage
        ? <LoadingIndicator size={64} />
        : <img className='size-14' src='../icon.png' alt='' draggable={false} />}
      <h1 className='text-2xl font-semibold tracking-tight'>
        {settings && !stage ? 'Desktop settings' : 'Corvori'}
      </h1>
      {message
        ? (
          <AlertMessage
            id='message'
            role='alert'
            dismissible={false}
            className='w-full text-left wrap-anywhere'
          >
            {message}
          </AlertMessage>
        )
        : (stage || !settings) && (
          <p
            id='message'
            role='status'
            className='text-muted-foreground text-sm wrap-anywhere'
          >
            {stage || 'Choose where to run your workspace.'}
          </p>
        )}
    </header>
  )
}

function Footer({ state }: ScreenProps) {
  const { stage, settings } = state
  return (
    <footer className='flex flex-wrap items-center justify-center gap-2'>
      {!stage && !settings && (
        <RippleButton
          variant='stealth'
          onClick={() => void host.settings()}
        >
          <SettingsIcon /> Desktop settings
        </RippleButton>
      )}
      {!stage && (
        <RippleButton id='cancel' variant='stealth' onClick={() => void host.close()}>
          Cancel
        </RippleButton>
      )}
      {(stage || settings) && (
        <RippleButton variant='stealth' onClick={() => void host.quit()}>
          Quit
        </RippleButton>
      )}
    </footer>
  )
}

function render(state: LauncherState) {
  root.render(
    <div className='flex h-dvh flex-col pt-(--bar-height)'>
      <div className='flex flex-1 flex-col overflow-y-auto px-6'>
        <main className='mx-auto my-auto flex w-full max-w-md flex-col gap-4 py-2'>
          <Heading state={state} />
          {!state.stage && (state.settings
            ? (
              <Suspense fallback={<p role='status'>Loading…</p>}>
                <DesktopPreferences variant='inset' />
              </Suspense>
            )
            : <ServerChoice state={state} />)}
          <Footer state={state} />
        </main>
      </div>
    </div>,
  )
}

window.addEventListener('unhandledrejection', event => {
  const message = extractErrorMessage(event.reason, 'Could not complete the operation.')
  render({
    message,
    stage: '',
    settings: false,
    recovery: false,
  })
})
host.listen(render)
