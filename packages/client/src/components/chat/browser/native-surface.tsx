import type { ViewerInput } from '@cv/core/browser'
import type { DesktopBridge } from '@cv/core/desktop'
import { type ReactNode, useEffectEvent, useLayoutEffect, useRef } from 'react'

type SurfaceProps = {
  token?: string
  send: (input: ViewerInput) => void
  clearFrame: () => void
  children: ReactNode
}

type Surface = {
  node: HTMLElement
  token: string
  place: DesktopBridge['browserView']
  mirror: (enabled: boolean) => void
  clearFrame: () => void
}

/** Use the live stream while Chromium reports that workspace UI covers the pane. */
function bindSurface({ node, token, place, mirror, clearFrame }: Surface) {
  let visible = false
  let mirroring = false
  let generation = 0
  let retry: ReturnType<typeof setTimeout>
  let fallback: ReturnType<typeof setTimeout>

  function cancelHandoff() {
    clearTimeout(fallback)
    node.removeEventListener('load', hide, true)
  }

  function hide() {
    cancelHandoff()
    node.inert = false
    void place(undefined)
  }

  function cover() {
    if (!mirroring) {
      clearFrame()
      mirror(true)
    }
    mirroring = true
    node.addEventListener('load', hide, true)
    // A stalled page must never obstruct a workspace dialog.
    fallback = setTimeout(hide, 300)
  }

  async function position(attempt = 0) {
    if (!visible) return
    clearTimeout(retry)
    const id = ++generation
    const { x, y, width, height } = node.getBoundingClientRect()
    if (x < 0 || y < 0 || !width || !height) return hide()
    const shown = await place({ token, x, y, width, height }).catch(() => false)
    if (id !== generation) return
    if (!shown) {
      // State and the native grant arrive on independent connections.
      if (attempt < 5) retry = setTimeout(() => void position(attempt + 1), 50)
      else cover()
      return
    }
    cancelHandoff()
    // The underlying image must not take keyboard focus through the native page.
    node.inert = true
    if (mirroring) {
      mirror(false)
      clearFrame()
    }
    mirroring = false
  }

  const measure = () => void position()
  const size = new ResizeObserver(measure)
  size.observe(node)
  const visibility = new IntersectionObserver(entries => {
    const entry = entries[entries.length - 1]
    visible = entry.isIntersecting && (!('isVisible' in entry) || !!entry.isVisible)
    generation++
    cancelHandoff()
    if (visible) measure()
    else cover()
  }, { trackVisibility: true, delay: 100 } as IntersectionObserverInit)
  visibility.observe(node)
  window.addEventListener('resize', measure)

  return () => {
    generation++
    visible = false
    clearTimeout(retry)
    size.disconnect()
    visibility.disconnect()
    window.removeEventListener('resize', measure)
    if (mirroring) mirror(false)
    hide()
  }
}

export function NativeSurface({ token, send, clearFrame, children }: SurfaceProps) {
  const ref = useRef<HTMLDivElement>(null)
  const mirror = useEffectEvent((key: string, enabled: boolean) => {
    send({ action: 'mirror', token: key, enabled })
  })
  const resetFrame = useEffectEvent(clearFrame)

  useLayoutEffect(() => {
    const node = ref.current
    const place = window.corvori?.browserView
    if (!node || !token || !place) return
    return bindSurface({
      node,
      token,
      place,
      mirror: enabled => mirror(token, enabled),
      clearFrame: resetFrame,
    })
  }, [token])

  return (
    <div ref={ref} className='absolute inset-0 flex items-center justify-center'>
      {children}
    </div>
  )
}
