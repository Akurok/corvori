import { VISUALIZE_HEIGHT, visualizeDocument, visualizeTheme } from '@/lib/visualize-document'
import { useLayoutEffect, useRef } from 'react'

export function VisualizeFrame({ title, html }: { title: string; html: string }) {
  const ref = useRef<HTMLIFrameElement>(null)
  useLayoutEffect(() => {
    const frame = ref.current!
    function onResize(event: MessageEvent) {
      if (event.source !== frame.contentWindow || event.origin !== 'null') return
      if (event.data?.type !== VISUALIZE_HEIGHT) return
      const { height } = event.data
      if (!Number.isFinite(height)) return
      frame.style.height = Math.min(1200, Math.max(48, Math.ceil(height))) + 'px'
    }
    function syncTheme() {
      frame.contentWindow?.postMessage(visualizeTheme(frame), '*')
    }
    const observer = new MutationObserver(syncTheme)
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['class'],
    })
    window.addEventListener('stylechange', syncTheme)
    window.addEventListener('message', onResize)
    frame.srcdoc = visualizeDocument(html, visualizeTheme(frame))
    return () => {
      observer.disconnect()
      window.removeEventListener('stylechange', syncTheme)
      window.removeEventListener('message', onResize)
    }
  }, [html])

  return (
    <iframe
      ref={ref}
      title={title}
      sandbox='allow-scripts'
      referrerPolicy='no-referrer'
      className='block h-32 w-full border-0'
    />
  )
}
