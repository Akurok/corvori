import { browserPath, type BrowserState, type ViewerInput } from '@cv/core/browser'

type ConnectionOptions = {
  ticket: () => Promise<{ ticket: string }>
  state: (state: BrowserState) => void
  frame: (blob: Blob) => void
  offline: () => void
}

/** Renew membership while connected. Never replay input on a new socket. */
export function connectBrowser(options: ConnectionOptions) {
  const url = new URL(browserPath, location.href)
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:'
  const socket = new WebSocket(url)
  let closed = false
  let renewal: ReturnType<typeof setInterval>
  const authenticate = async () => {
    try {
      const grant = await options.ticket()
      if (socket.readyState !== WebSocket.OPEN) return
      const highDensity = window.devicePixelRatio > 1
      socket.send(
        JSON.stringify({ ...grant, highDensity, native: !!window.corvori?.browserView }),
      )
    } catch {
      socket.close()
    }
  }
  socket.onopen = () => {
    void authenticate()
    renewal = setInterval(() => void authenticate(), 30000)
  }
  socket.onmessage = event => {
    if (closed) return
    if (typeof event.data === 'string') options.state(JSON.parse(event.data))
    else options.frame(event.data)
  }
  socket.onclose = () => {
    clearInterval(renewal)
    if (!closed) options.offline()
  }
  return {
    send(
      input: ViewerInput,
      state: Pick<BrowserState, 'selected' | 'revision'> | undefined,
    ) {
      if (socket.readyState === WebSocket.OPEN) {
        socket.send(
          JSON.stringify({ input, tabId: state?.selected, revision: state?.revision }),
        )
      }
    },
    close() {
      closed = true
      clearInterval(renewal)
      socket.close()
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
