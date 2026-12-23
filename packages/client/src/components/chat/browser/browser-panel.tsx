import { ArrowLeftIcon, ArrowRightIcon, GlobeIcon, RefreshCwIcon, XIcon } from '@/components/ui/icons'
import { Input } from '@/components/ui/input'
import { RippleButton } from '@/components/ui/ripple-button'
import { Select } from '@/components/ui/select'
import { api } from '@cv/convex/_generated/api'
import { type BrowserState, browserUrl, type ViewerInput, viewports } from '@cv/core/browser'
import { useAction } from 'convex/react'
import type { FunctionReturnType } from 'convex/server'
import { useCallback, useEffect, useRef, useState } from 'react'
import { browserPoint, connectBrowser, keyboardInput } from './connection'

type Grant = NonNullable<FunctionReturnType<typeof api.sessions.browserAccess>>
type Send = (input: ViewerInput) => void
type Controls = { state: BrowserState; send: Send; active: boolean }
const labels = {
  agent: 'Agent in control',
  member: 'Member in control',
  paused: 'Control paused',
}

function useBrowser(grant: Grant) {
  const ticket = useAction(api.actions.sessions.browserTicket)
  const [state, setState] = useState<BrowserState>()
  const [offline, setOffline] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const element = useRef<HTMLImageElement | null>(null)
  const frame = useRef<string | undefined>(undefined)
  const image = useCallback((node: HTMLImageElement | null) => {
    element.current = node
    if (node && frame.current) node.src = frame.current
  }, [])
  const client = useRef<ReturnType<typeof connectBrowser> | null>(null)
  const send = useCallback<Send>(input => client.current?.send(input), [])
  useEffect(() => {
    function clear() {
      if (frame.current) URL.revokeObjectURL(frame.current)
      frame.current = undefined
      element.current?.removeAttribute('src')
    }
    const connection = connectBrowser({
      ticket: () => ticket({ sessionId: grant.sessionId }),
      state: next => {
        if (!next.url || next.navigationError) clear()
        setState(next)
      },
      frame: blob => {
        if (frame.current) URL.revokeObjectURL(frame.current)
        frame.current = URL.createObjectURL(blob)
        if (element.current) element.current.src = frame.current
      },
      offline: () => {
        clear()
        setOffline(true)
      },
    })
    client.current = connection
    return () => {
      connection.close()
      client.current = null
      clear()
    }
  }, [ticket, grant.sessionId, attempt])
  const retry = () => {
    setState(undefined)
    setOffline(false)
    setAttempt(i => i + 1)
  }
  return { state, send, offline, retry, image }
}

export default function BrowserPanel({ grant }: { grant: Grant }) {
  const { state, send, offline, retry, image } = useBrowser(grant)
  const [mode, setMode] = useState('Fixed')
  const active = state?.controller === 'you'
  return (
    <section aria-label='Live browser' className='flex min-h-0 flex-1 flex-col gap-2 p-3'>
      {offline
        ? <RippleButton onClick={retry}>Reconnect browser</RippleButton>
        : state && (
          <>
            <ControlBar
              state={state}
              send={send}
              grant={grant}
              mode={mode}
              setMode={setMode}
            />
            <AddressBar state={state} send={send} active={active} />
            {state.crashed && (
              <p role='alert' className='text-muted-foreground text-sm'>
                Chromium stopped. Temporary sign-ins were cleared.
              </p>
            )}
            {state.error && (
              <p role='alert' className='text-destructive text-sm'>{state.error}</p>
            )}
            {state.setup && active && grant.admin
              && (
                <RippleButton
                  disabled={state.installing}
                  onClick={() => send({ action: 'install' })}
                >
                  {state.installing ? 'Installing Chromium…' : 'Install Chromium'}
                </RippleButton>
              )}
          </>
        )}
      <div className='bg-muted relative flex min-h-0 flex-1 items-center justify-center overflow-hidden rounded-xl'>
        {state && !offline && !state.navigationError && (
          <BrowserSurface
            state={state}
            active={active}
            send={send}
            image={image}
            mode={mode}
          />
        )}
        {state?.navigationError && !offline && (
          <p role='alert' className='max-w-sm p-5 text-center text-sm wrap-anywhere'>
            {state.navigationError}
          </p>
        )}
        {!state?.url && !offline && (
          <div className='text-muted-foreground flex flex-col items-center gap-3 p-5 text-center text-sm'>
            <GlobeIcon className='size-8' />
            {state
              && (active
                ? 'Enter a web address to start.'
                : 'Waiting for a page to open.')}
          </div>
        )}
      </div>
    </section>
  )
}

const viewportOptions = [
  { value: 'Fixed', label: 'Fixed' },
  ...Object.keys(viewports).map(name => ({ value: name, label: name })),
  { value: 'Follow', label: 'Follow sidebar' },
]

type ViewportProps = {
  state: BrowserState
  send: Send
  mode: string
  setMode: (value: string) => void
}

function ViewportPicker({ state, send, mode, setMode }: ViewportProps) {
  return (
    <Select
      items={viewportOptions}
      value={mode}
      disabled={!state.url || !!state.navigationError}
      onValueChange={value => {
        if (!value) return
        setMode(value)
        const preset = viewports[value as keyof typeof viewports]
        if (preset) send({ action: 'resize', width: preset[0], height: preset[1] })
      }}
    >
      <Select.Trigger aria-label='Browser viewport' variant='input' size='sm'>
        <Select.Value />
      </Select.Trigger>
      <Select.Content positionMethod='fixed'>
        <Select.Group>
          {viewportOptions.map(({ value, label }) => (
            <Select.Item key={value} value={value}>{label}</Select.Item>
          ))}
        </Select.Group>
      </Select.Content>
    </Select>
  )
}

function ControlBar({ grant, ...props }: ViewportProps & { grant: Grant }) {
  const { state, send } = props
  const active = state.controller === 'you'
  return (
    <div className='@container flex items-center justify-between gap-2'>
      <div className='text-muted-foreground flex min-w-0 items-center gap-2 text-xs'>
        {state.controller === 'you'
          ? <ViewportPicker {...props} />
          : <span role='status'>{labels[state.controller]}</span>}
        <span className='hidden whitespace-nowrap @sm:inline'>
          {state.width} × {state.height}
        </span>
      </div>
      {grant.access === 'control' && (
        <RippleButton
          size='sm'
          className='shrink-0'
          title='The page stays visible to authorized viewers and agents.'
          disabled={state.controller === 'member'}
          onClick={() => send({ action: active ? 'release' : 'take' })}
        >
          {active
            ? 'Return to agent'
            : state.crashed
            ? 'Restart browser'
            : 'Take control'}
        </RippleButton>
      )}
    </div>
  )
}

function AddressBar({ state, send, active }: Controls) {
  const [draft, setDraft] = useState<string>()
  const controls = [
    ['back', ArrowLeftIcon],
    ['forward', ArrowRightIcon],
    ['reload', RefreshCwIcon],
  ] as const
  return (
    <form
      className='flex items-center gap-1'
      onSubmit={event => {
        event.preventDefault()
        const address = (draft ?? state.url).trim()
        if (!address) return
        const local = /^(localhost|127\.0\.0\.1|\[::1\])(:|\/|$)/i.test(address)
        const prefix = local ? 'http://' : 'https://'
        const url = browserUrl(address.includes('://') ? address : prefix + address)
        if (!url || url.href.length > 4096) {
          const field = event.currentTarget.querySelector('input')!
          field.setCustomValidity('Enter a valid HTTP or HTTPS address.')
          field.reportValidity()
          return
        }
        send({ action: 'navigate', url: url.href })
        setDraft(undefined)
      }}
    >
      {controls.map(([action, Icon]) => (
        <RippleButton
          key={action}
          aria-label={action}
          disabled={!active || !state.url}
          variant='stealth'
          size='icon'
          className='size-7 shrink-0'
          onClick={() => send({ action })}
        >
          <Icon />
        </RippleButton>
      ))}
      <Input
        size='sm'
        aria-label='Browser address'
        placeholder='Enter URL'
        readOnly={!active}
        value={draft ?? state.url}
        onChange={event => {
          event.currentTarget.setCustomValidity('')
          setDraft(event.target.value)
        }}
        onBlur={event => {
          event.currentTarget.setCustomValidity('')
          setDraft(undefined)
        }}
      />
      <RippleButton
        aria-label='Close browser and clear cookies'
        variant='stealth'
        size='icon'
        className='size-7 shrink-0'
        disabled={!active}
        onClick={() => send({ action: 'close' })}
      >
        <XIcon />
      </RippleButton>
    </form>
  )
}

type SurfaceProps = Controls & {
  image: React.RefCallback<HTMLImageElement>
  mode: string
}

function BrowserSurface({ image, state, active, send, mode }: SurfaceProps) {
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!box.current || !active || !state.url || mode !== 'Follow') return
    let timer: ReturnType<typeof setTimeout>
    const observer = new ResizeObserver(([entry]) => {
      const { width, height } = entry.contentRect
      clearTimeout(timer)
      const clamp = (n: number) => Math.max(240, Math.min(2560, Math.round(n)))
      timer = setTimeout(
        () => send({ action: 'resize', width: clamp(width), height: clamp(height) }),
        120,
      )
    })
    observer.observe(box.current)
    return () => {
      clearTimeout(timer)
      observer.disconnect()
    }
  }, [mode, active, send, state.url])
  return (
    <div
      ref={box}
      className='absolute inset-0 flex items-center justify-center overflow-hidden'
    >
      <img
        ref={image}
        hidden={!state.url}
        alt='Live browser page'
        tabIndex={active ? 0 : -1}
        draggable={false}
        className='focus-visible:outline-primary max-h-full max-w-full select-none'
        style={{
          aspectRatio: state.width / state.height,
          width: '100%',
          objectFit: 'contain',
        }}
        onClick={event => {
          if (!active) return
          event.currentTarget.focus()
          const point = browserPoint(event.clientX, event.clientY,
            event.currentTarget.getBoundingClientRect(), state)
          if (point) send({ action: 'click', ...point })
        }}
        onWheel={event => {
          if (!active) return
          const point = browserPoint(event.clientX, event.clientY,
            event.currentTarget.getBoundingClientRect(), state)
          if (point) {
            send({ action: 'scroll', ...point, dx: event.deltaX, dy: event.deltaY })
          }
        }}
        onPaste={event => {
          if (active) {
            const text = event.clipboardData.getData('text')
            for (let i = 0; i < text.length; i += 8192) {
              send({ action: 'type', text: text.slice(i, i + 8192) })
            }
          }
        }}
        onKeyDown={event => {
          if (!active) return
          const input = keyboardInput(event.nativeEvent)
          if (!input) return
          event.preventDefault()
          event.stopPropagation()
          send(input)
        }}
      />
    </div>
  )
}
