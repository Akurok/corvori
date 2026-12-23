import { DesktopPromptHost } from '@/components/desktop-prompt-host'
import { AlertMessage } from '@/components/ui/alert-message'
import { SettingsIcon } from '@/components/ui/icons'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { LoadingIndicator } from '@/components/ui/loading-indicator'
import { OverlayScrollArea } from '@/components/ui/overlay-scroll-area'
import { RippleButton } from '@/components/ui/ripple-button'
import '@/globals.css'
import { installTitlebar } from '@/lib/desktop-titlebar'
import { extractErrorMessage } from '@/lib/errors'
import { APP_NAME } from '@cv/core/const'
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

function applyTheme() {
  document.documentElement.classList.toggle('dark', theme.matches)
}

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
          type='text'
          inputMode='url'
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
    <header className='flex flex-col items-center gap-2 text-center select-none [app-region:drag]'>
      {stage
        ? <LoadingIndicator size={64} />
        : !settings && (
          <img className='size-14' src='../icon.png' alt='' draggable={false} />
        )}
      {!stage && (
        <h1 className='text-2xl font-semibold tracking-tight'>
          {settings ? 'Desktop settings' : APP_NAME}
        </h1>
      )}
      {message
        ? (
          <AlertMessage
            id='message'
            role='alert'
            dismissible={false}
            className='w-full text-left wrap-anywhere select-text [app-region:no-drag]'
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

function LauncherScreen({ state }: { state?: LauncherState }) {
  return (
    <>
      {state && (
        <div className='flex h-dvh flex-col'>
          <div className='h-6 shrink-0 [app-region:drag]' />
          <OverlayScrollArea
            className='flex-1'
            contentClassName='flex min-h-full flex-col px-6 pb-6'
          >
            <main className='mx-auto my-auto flex w-full max-w-md flex-col gap-4'>
              <Heading state={state} />
              {!state.stage && (state.settings
                ? (
                  <Suspense
                    fallback={
                      <div className='flex justify-center py-6'>
                        <LoadingIndicator size={36} />
                      </div>
                    }
                  >
                    <DesktopPreferences variant='inset' />
                  </Suspense>
                )
                : <ServerChoice state={state} />)}
              <Footer state={state} />
            </main>
          </OverlayScrollArea>
        </div>
      )}
      <DesktopPromptHost />
    </>
  )
}

function render(state?: LauncherState) {
  root.render(<LauncherScreen state={state} />)
}

render()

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
