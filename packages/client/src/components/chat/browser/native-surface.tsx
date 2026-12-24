import type { BrowserSnapshot } from '@cv/core/desktop'
import { useLayoutEffect, useRef } from 'react'

type SurfaceRect = Pick<DOMRectReadOnly, 'left' | 'right' | 'top' | 'bottom'>
type FreezeBounds = BrowserSnapshot['bounds']

const overlaySelector = [
  '[role=dialog]',
  '[role=alertdialog]',
  '[role=listbox]',
  '[role=menu]',
  '[data-slot=dialog-overlay]',
  '[data-slot=alert-dialog-overlay]',
  '[data-slot=sheet-overlay]',
  '[data-slot=drawer-overlay]',
  '[data-slot=popover-content]',
  '[data-slot=select-content]',
  '[data-slot=dropdown-menu-content]',
  '[data-slot=dropdown-menu-sub-content]',
  '[data-slot=tooltip-content]',
  '[data-slot=code-completion]',
  '[data-context-menu]',
  '[data-sonner-toast]',
].join(',')

function intersects(a: SurfaceRect, b: SurfaceRect) {
  return a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top
}

/** Return true when a visible overlay overlaps the target surface bounds. */
export function hasVisibleOverlay(surface?: SurfaceRect, root: ParentNode = document) {
  for (const element of root.querySelectorAll(overlaySelector)) {
    if (element.closest('[hidden]')) continue
    const box = element.getBoundingClientRect()
    if (!box.width || !box.height) continue
    if (surface && !intersects(box, surface)) continue
    const style = element.ownerDocument.defaultView?.getComputedStyle(element)
    if (style?.display === 'none') continue
    if (style?.visibility !== 'hidden' && style?.visibility !== 'collapse') return true
  }
  return false
}

/** Compute inline positioning that aligns a freeze-frame exactly over the native view. */
export function freezeFrameBox(
  bounds: FreezeBounds,
  surface: Pick<DOMRectReadOnly, 'left' | 'top'>,
) {
  return {
    left: bounds.x - surface.left,
    top: bounds.y - surface.top,
    width: bounds.width,
    height: bounds.height,
  }
}

function waitFrames(count: number) {
  return new Promise<void>(resolve => {
    let remaining = count
    const step = () => {
      if (--remaining <= 0) resolve()
      else requestAnimationFrame(step)
    }
    requestAnimationFrame(step)
  })
}

function positionFreeze(
  img: HTMLImageElement,
  bounds: FreezeBounds,
  surface: Pick<DOMRectReadOnly, 'left' | 'top'>,
) {
  const box = freezeFrameBox(bounds, surface)
  img.style.left = `${box.left}px`
  img.style.top = `${box.top}px`
  img.style.width = `${box.width}px`
  img.style.height = `${box.height}px`
  img.style.objectFit = ''
}

function fillFreeze(img: HTMLImageElement) {
  img.style.left = '0px'
  img.style.top = '0px'
  img.style.width = '100%'
  img.style.height = '100%'
  img.style.objectFit = 'contain'
}

async function paintFreezeFrame(
  img: HTMLImageElement,
  url: string,
  bounds: FreezeBounds,
  surface: Pick<DOMRectReadOnly, 'left' | 'top'>,
) {
  positionFreeze(img, bounds, surface)
  img.src = url
  img.hidden = false
  await img.decode().catch(() => {})
  // Wait until the decoded frame has been painted, committed, and activated in Viz.
  await waitFrames(3)
}

function readSurface(node: HTMLDivElement) {
  const rect = node.getBoundingClientRect()
  const x = Math.round(rect.left), y = Math.round(rect.top)
  const width = Math.round(rect.width), height = Math.round(rect.height)
  const visible = !document.hidden && width > 0 && height > 0 && x >= 0 && y >= 0
  const overlapped = visible && hasVisibleOverlay(rect)
  const key = visible && !overlapped ? [x, y, width, height].join() : ''
  return { rect, x, y, width, height, visible, overlapped, key }
}

/** Native child views sit above the DOM, so overlapping overlays swap to a freeze-frame. */
export function NativeSurface({ token }: { token: string }) {
  const ref = useRef<HTMLDivElement>(null)
  const freezeRef = useRef<HTMLImageElement>(null)
  useLayoutEffect(() => {
    const place = window.corvori?.browserView
    const capture = window.corvori?.browserCapture
    const node = ref.current
    if (!node || !place) return
    let active = true
    let frame = 0
    let previous = ''
    let pending = false
    let freezeUrl: string | undefined
    let capturedSize: { width: number; height: number } | undefined

    function clearFreeze() {
      if (freezeRef.current) {
        freezeRef.current.hidden = true
        freezeRef.current.removeAttribute('src')
        freezeRef.current.style.left = ''
        freezeRef.current.style.top = ''
        freezeRef.current.style.width = ''
        freezeRef.current.style.height = ''
        freezeRef.current.style.objectFit = ''
      }
      if (freezeUrl) {
        URL.revokeObjectURL(freezeUrl)
        freezeUrl = undefined
      }
      capturedSize = undefined
    }

    async function occlude() {
      const snapshot = capture ? await capture(token).catch(() => undefined) : undefined
      const current = readSurface(node!)
      if (!active || !current.overlapped) return
      if (snapshot && snapshot.bytes.byteLength > 0 && freezeRef.current) {
        clearFreeze()
        const copy = new Uint8Array(snapshot.bytes)
        freezeUrl = URL.createObjectURL(new Blob([copy], { type: 'image/png' }))
        capturedSize = { width: current.rect.width, height: current.rect.height }
        await paintFreezeFrame(freezeRef.current, freezeUrl, snapshot.bounds,
          current.rect)
        if (!active || !readSurface(node!).overlapped) return clearFreeze()
      }
      await place!(undefined).catch(() => {})
      if (!active) return clearFreeze()
      previous = ''
    }

    async function reveal(next: ReturnType<typeof readSurface>) {
      const ok = await place!({
        token,
        x: next.x,
        y: next.y,
        width: next.width,
        height: next.height,
      }).catch(() => false)
      if (!active) return
      previous = ok ? next.key : ''
      if (!ok || !freezeUrl) return
      await waitFrames(3)
      if (active && previous === next.key && !readSurface(node!).overlapped) clearFreeze()
    }

    function update() {
      frame = requestAnimationFrame(update)
      if (pending) return
      const next = readSurface(node!)
      if (!next.visible && freezeUrl) clearFreeze()
      else if (
        freezeUrl && capturedSize && freezeRef.current
        && (Math.abs(next.rect.width - capturedSize.width) > 0.5
          || Math.abs(next.rect.height - capturedSize.height) > 0.5)
      ) {
        fillFreeze(freezeRef.current)
        capturedSize = undefined
      }
      if (previous === next.key) return
      pending = true
      const task = next.key
        ? reveal(next)
        : next.overlapped
        ? occlude()
        : place!(undefined)
          .then(() => {
            previous = ''
            clearFreeze()
          })
          .catch(() => {
            previous = ''
          })
      void task.finally(() => {
        pending = false
      })
    }

    update()
    return () => {
      active = false
      cancelAnimationFrame(frame)
      clearFreeze()
      void place(undefined)
    }
  }, [token])

  return (
    <div ref={ref} className='absolute inset-0'>
      <img
        ref={freezeRef}
        hidden
        alt=''
        draggable={false}
        className='pointer-events-none absolute select-none'
      />
    </div>
  )
}
