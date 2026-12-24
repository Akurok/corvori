import { ArrowLeftIcon, ArrowRightIcon, RefreshCwIcon } from '@/components/ui/icons'
import { Input } from '@/components/ui/input'
import { RippleButton } from '@/components/ui/ripple-button'
import { Select } from '@/components/ui/select'
import { api } from '@cv/convex/_generated/api'
import { type BrowserState, browserUrl, type ViewerInput, viewports } from '@cv/core/browser'
import { useAction } from 'convex/react'
import type { FunctionReturnType } from 'convex/server'
import { useCallback, useEffect, useRef, useState } from 'react'
import { browserPoint, connectBrowser, keyboardInput } from './connection'

import { NativeSurface } from './native-surface'

export type Grant = NonNullable<FunctionReturnType<typeof api.sessions.browserAccess>>

type Send = (input: ViewerInput) => void
type Controls = { state: BrowserState; send: Send; active: boolean }

export function useBrowser(grant?: Grant) {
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
  const selected = state?.selected
  const revision = state?.revision

  const send = useCallback<Send>(input => {
    client.current?.send(input,
      revision === undefined ? undefined : { selected, revision })
  }, [selected, revision])

  const sessionId = grant?.sessionId

  useEffect(() => {
    if (!sessionId) return
    let previous: BrowserState | undefined
    function clear() {
      if (frame.current) URL.revokeObjectURL(frame.current)
      frame.current = undefined
      element.current?.removeAttribute('src')
    }
    const connection = connectBrowser({
      ticket: () => ticket({ sessionId }),
      state: next => {
        if (
          !next.url || next.navigationError || next.selected !== previous?.selected
          || next.revision !== previous?.revision
        ) clear()
        previous = next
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
  }, [ticket, sessionId, attempt])

  const retry = () => {
    setState(undefined)
    setOffline(false)
    setAttempt(i => i + 1)
  }

  return { state, send, offline, retry, image }
}

type PanelProps = Pick<ReturnType<typeof useBrowser>, 'image' | 'send'> & {
  grant: Grant
  state: BrowserState
}

export function BrowserPanel({ grant, state, send, image }: PanelProps) {
  const active = grant.access === 'control'
  const pending = state.pending
  return (
    <section aria-label='Live browser' className='flex min-h-0 flex-1 flex-col gap-2 p-3'>
      <div className='flex items-center gap-2'>
        <AddressBar state={state} active={active} send={send} />
        {active && <ViewportPicker state={state} send={send} />}
      </div>
      {pending && active && (
        <div className='bg-muted flex items-center gap-2 rounded-xl p-2 text-sm'>
          <span className='flex-1 wrap-anywhere'>Open {pending.origin}?</span>
          <RippleButton
            size='sm'
            variant='stealth'
            onClick={() => send({ action: 'dismiss', requestId: pending.id })}
          >
            Cancel
          </RippleButton>
          <RippleButton
            size='sm'
            onClick={() => send({ action: 'allow', requestId: pending.id })}
          >
            Open once
          </RippleButton>
        </div>
      )}
      {state.crashed && <p role='alert'>Browser stopped. Reload this tab to retry.</p>}
      {state.setup && active && grant.admin && (
        <RippleButton
          disabled={state.installing}
          onClick={() => send({ action: 'install' })}
        >
          {state.installing ? 'Installing Chromium…' : 'Install Chromium'}
        </RippleButton>
      )}
      <div className='bg-muted relative flex min-h-0 flex-1 items-center justify-center overflow-hidden rounded-xl'>
        {state.navigationError
          ? (
            <p role='alert' className='max-w-sm p-5 text-center text-sm wrap-anywhere'>
              {state.navigationError}
            </p>
          )
          : state.sleeping && !active
          ? <p>Waiting for this page to open.</p>
          : !state.crashed && !state.sleeping && (
            <BrowserSurface state={state} active={active} send={send} image={image} />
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

function ViewportPicker({ state, send }: Pick<Controls, 'state' | 'send'>) {
  return (
    <Select
      items={viewportOptions}
      value={state.mode}
      disabled={!state.url || !!state.navigationError}
      onValueChange={value => {
        if (!value) return
        const mode = value as keyof typeof viewports | 'Fixed' | 'Follow'
        const [width, height] = mode === 'Follow'
          ? [state.width, state.height]
          : viewports[mode === 'Fixed' ? 'Desktop' : mode]
        send({ action: 'resize', width, height, mode })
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

export function AddressBar(
  { state, send, active }: Omit<Controls, 'state'> & { state?: BrowserState },
) {
  const [draft, setDraft] = useState<string>()
  const controls = [
    ['back', ArrowLeftIcon],
    ['forward', ArrowRightIcon],
    ['reload', RefreshCwIcon],
  ] as const
  return (
    <form
      className={state
        ? 'flex min-w-0 flex-1 items-center gap-1'
        : 'mx-auto w-full max-w-lg p-6'}
      onSubmit={event => {
        event.preventDefault()
        const address = (draft ?? state?.url ?? '').trim()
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
        send(
          state
            ? { action: 'navigate', url: url.href }
            : { action: 'open', url: url.href },
        )
        setDraft(undefined)
      }}
    >
      {state && controls.map(([action, Icon]) => (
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
        autoFocus={!state}
        size={state ? 'sm' : undefined}
        aria-label={state ? 'Browser address' : 'New tab address'}
        placeholder='Enter URL'
        readOnly={!active}
        value={draft ?? state?.url ?? ''}
        onChange={event => {
          event.currentTarget.setCustomValidity('')
          setDraft(event.target.value)
        }}
        onBlur={event => {
          event.currentTarget.setCustomValidity('')
          setDraft(undefined)
        }}
      />
    </form>
  )
}

type SurfaceProps = Controls & {
  image: React.RefCallback<HTMLImageElement>
}

function BrowserSurface({ image, state, active, send }: SurfaceProps) {
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!box.current || !active || !state.url || !state.following) return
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
  }, [state.following, active, send, state.url])
  return (
    <div
      ref={box}
      className='absolute inset-0 flex items-center justify-center overflow-hidden'
    >
      {state.native ? <NativeSurface token={state.native} /> : (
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
      )}
    </div>
  )
}
