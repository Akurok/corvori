import { getToolErrorText, getToolStatus } from '@/lib/chat/parts'
import { VISUALIZE_HEIGHT, visualizeDocument, visualizeTheme } from '@/lib/chat/visualize-document'
import { visualizeInput } from '@cv/core/types/visualize'
import { useLayoutEffect, useRef } from 'react'

import type { ToolRendererProps } from './tool-part-block'

export function VisualizeBlock({ part, forceError }: ToolRendererProps) {
  const status = getToolStatus(part)
  if (forceError || status === 'error') {
    return (
      <p role='status'>{getToolErrorText(part) || 'Visualization was not published.'}</p>
    )
  }
  if (status !== 'complete') {
    return (
      <p role='status' className='text-muted-foreground text-sm'>
        Preparing visualization…
      </p>
    )
  }

  const output = part.output as { published?: boolean } | null
  const input = visualizeInput.safeParse(part.input)
  if (!input.success || output?.published !== true) {
    return <p role='status'>Visualization unavailable.</p>
  }
  return (
    <figure className='m-0 w-full min-w-0' data-tool-call-id={part.toolCallId}>
      <figcaption className='mb-2 text-sm font-medium'>{input.data.title}</figcaption>
      <VisualizeFrame {...input.data} />
    </figure>
  )
}

function VisualizeFrame({ title, html }: { title: string; html: string }) {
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
