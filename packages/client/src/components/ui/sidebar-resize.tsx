import { cn } from '@/lib/utils'
import { type RefObject, useState } from 'react'

export type SidebarResize = { initial?: number; save: (width: number) => void }

export function useSidebarResize(
  side: 'left' | 'right',
  sidebarRef: RefObject<HTMLDivElement | null>,
  resize?: SidebarResize,
) {
  const [pixels = resize?.initial, setPixels] = useState<number>()
  const [dragging, setDragging] = useState(false)
  const limit = (w: number) => Math.max(320, Math.min(w, window.innerWidth - 560))

  const handle = resize && (
    <button
      type='button'
      aria-label='Resize sidebar'
      role='separator'
      aria-orientation='vertical'
      aria-valuemin={320}
      aria-valuemax={limit(Infinity)}
      aria-valuenow={limit(pixels ?? 320)}
      className={cn(
        'hover:bg-primary/30 focus-visible:bg-primary/40 absolute inset-y-0 z-30 w-1.5 cursor-col-resize touch-none',
        side === 'right' ? 'left-0' : 'right-0',
      )}
      onPointerDown={event => {
        event.currentTarget.setPointerCapture(event.pointerId)
        setDragging(true)
      }}
      onPointerMove={event => {
        if (!event.currentTarget.hasPointerCapture(event.pointerId)) return
        const box = sidebarRef.current!.getBoundingClientRect()
        setPixels(
          limit(
            side === 'right' ? box.right - event.clientX : event.clientX - box.left,
          ),
        )
      }}
      onLostPointerCapture={() => {
        setDragging(false)
        if (pixels) resize.save(pixels)
      }}
      onKeyDown={event => {
        if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
        event.preventDefault()
        const delta = (event.key === 'ArrowLeft') === (side === 'right') ? 32 : -32
        const next = limit(sidebarRef.current!.offsetWidth + delta)
        setPixels(next)
        resize.save(next)
      }}
    />
  )
  return { pixels, dragging, handle }
}
