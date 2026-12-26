import { browserPath, type BrowserState, type ViewerInput } from '@cv/core/browser'

type ConnectionOptions = {
  ticket: () => Promise<{ ticket: string }>
  state: (state: BrowserState) => void
  frame: (blob: Blob) => void
  offline: () => void
  url?: string
  reconnectDelay?: (attempt: number) => number
}

const renewIntervalMs = 30_000
const baseReconnectMs = 500
const maxReconnectMs = 15_000

export function defaultReconnectDelay(attempt: number) {
  return Math.min(maxReconnectMs, baseReconnectMs * 2 ** attempt)
}

function browserSocketUrl(explicit?: string) {
  if (explicit) return explicit
  const url = new URL(browserPath, location.href)
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:'
  return url.toString()
}

function authPayload(grant: { ticket: string }) {
  const highDensity = typeof window !== 'undefined' && window.devicePixelRatio > 1
  const native = typeof window !== 'undefined' && !!window.corvori?.browserView
  const dark = typeof document !== 'undefined'
    && document.documentElement.classList.contains('dark')
  return JSON.stringify({
    ...grant,
    highDensity,
    native,
    colorScheme: dark ? 'dark' : 'light',
  })
}

function canReconnectNow() {
  const hidden = typeof document !== 'undefined' && document.visibilityState === 'hidden'
  const disconnected = typeof navigator !== 'undefined' && navigator.onLine === false
  return !hidden && !disconnected
}

/** Renew membership while connected and reconnect automatically after drops. Never replay input on a new socket. */
export function connectBrowser(options: ConnectionOptions) {
  const endpoint = browserSocketUrl(options.url)
  const delayFor = options.reconnectDelay ?? defaultReconnectDelay
  let closed = false
  let socket: WebSocket | undefined
  let renewal: ReturnType<typeof setInterval> | undefined
  let retry: ReturnType<typeof setTimeout> | undefined
  let attempt = 0
  let authenticating = false

  const clearTimers = () => {
    clearInterval(renewal)
    renewal = undefined
    clearTimeout(retry)
    retry = undefined
  }

  const authenticate = async (target: WebSocket) => {
    if (authenticating || closed || socket !== target) return
    authenticating = true
    try {
      const grant = await options.ticket()
      if (closed || socket !== target || target.readyState !== WebSocket.OPEN) return
      target.send(authPayload(grant))
    } catch {
      if (socket === target) target.close()
    } finally {
      authenticating = false
    }
  }

  const scheduleReconnect = () => {
    if (closed || retry !== undefined || !canReconnectNow()) return
    const delay = delayFor(attempt++)
    retry = setTimeout(() => {
      retry = undefined
      open()
    }, delay)
  }

  const open = () => {
    if (closed || socket) return
    clearTimeout(retry)
    retry = undefined
    const next = new WebSocket(endpoint)
    socket = next
    next.onopen = () => {
      if (closed || socket !== next) return
      void authenticate(next)
      renewal = setInterval(() => void authenticate(next), renewIntervalMs)
    }
    next.onmessage = event => {
      if (closed || socket !== next) return
      if (typeof event.data === 'string') {
        attempt = 0
        options.state(JSON.parse(event.data))
      } else {
        options.frame(event.data)
      }
    }
    next.onclose = () => {
      if (socket !== next) return
      socket = undefined
      clearInterval(renewal)
      renewal = undefined
      if (closed) return
      options.offline()
      scheduleReconnect()
    }
  }

  const onVisible = () => {
    if (closed || document.visibilityState !== 'visible') return
    if (socket?.readyState === WebSocket.OPEN) {
      void authenticate(socket)
      return
    }
    if (!socket) {
      attempt = 0
      open()
    }
  }

  const onOnline = () => {
    if (closed || socket || !canReconnectNow()) return
    attempt = 0
    open()
  }

  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', onVisible)
  }
  if (typeof window !== 'undefined') {
    window.addEventListener('online', onOnline)
  }
  open()

  return {
    send(
      input: ViewerInput,
      state: Pick<BrowserState, 'selected' | 'revision'> | undefined,
    ) {
      if (socket?.readyState === WebSocket.OPEN) {
        socket.send(
          JSON.stringify({ input, tabId: state?.selected, revision: state?.revision }),
        )
      }
    },
    close() {
      closed = true
      clearTimers()
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onVisible)
      }
      if (typeof window !== 'undefined') {
        window.removeEventListener('online', onOnline)
      }
      const active = socket
      socket = undefined
      active?.close()
    },
  }
}

export function browserPoint(
  clientX: number,
  clientY: number,
  rect: DOMRect,
  state: Pick<BrowserState, 'width' | 'height'>,
) {
  const scale = Math.min(rect.width / state.width, rect.height / state.height)
  const left = rect.left + (rect.width - state.width * scale) / 2
  const top = rect.top + (rect.height - state.height * scale) / 2
  const x = Math.floor((clientX - left) / scale)
  const y = Math.floor((clientY - top) / scale)
  if (x >= 0 && y >= 0 && x < state.width && y < state.height) return { x, y }
}

export function keyboardInput(event: KeyboardEvent): ViewerInput | undefined {
  if (
    event.isComposing || event.key === 'Tab'
    || ['Control', 'Meta', 'Alt', 'Shift'].includes(event.key)
  ) return
  if ((event.ctrlKey || event.metaKey) && event.key === 'v') return
  if (event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey) {
    return { action: 'type', text: event.key }
  }
  const modifiers = [
    event.ctrlKey && 'Control',
    event.metaKey && 'Meta',
    event.altKey && 'Alt',
    event.shiftKey && 'Shift',
  ]
  return { action: 'press', text: [...modifiers.filter(Boolean), event.key].join('+') }
}
