import { useLayoutEffect, useRef } from 'react'

/** Native child views sit above the DOM, including menus and dialogs. */
export function NativeSurface({ token }: { token: string }) {
  const ref = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const place = window.corvori?.browserView
    const node = ref.current
    if (!node || !place) return
    let frame = 0
    let previous = ''
    let pending = false
    function update() {
      frame = requestAnimationFrame(update)
      if (pending) return
      const rect = node!.getBoundingClientRect()
      const x = Math.round(rect.left), y = Math.round(rect.top)
      const width = Math.round(rect.width), height = Math.round(rect.height)
      const blocked = document.hidden || !width || !height || x < 0 || y < 0
        || document.querySelector(
          '[role=dialog],[role=alertdialog],[role=listbox],[role=menu]',
        )
      const key = blocked ? '' : [x, y, width, height].join()
      if (previous === key) return
      pending = true
      void place!(key ? { token, x, y, width, height } : undefined).then(ok => {
        previous = ok ? key : ''
      }).catch(() => {
        previous = ''
      }).finally(() => {
        pending = false
      })
    }
    update()
    return () => {
      cancelAnimationFrame(frame)
      void place(undefined)
    }
  }, [token])
  return <div ref={ref} className='absolute inset-0' />
}
