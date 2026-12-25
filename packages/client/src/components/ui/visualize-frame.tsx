import { mountVisualization } from '@/lib/chat/visualize-document'
import type { VisualizeInput } from '@cv/core/types/visualize'
import { useLayoutEffect, useRef } from 'react'

export function VisualizeFrame({ title, html }: VisualizeInput) {
  const ref = useRef<HTMLIFrameElement>(null)
  useLayoutEffect(() => mountVisualization(ref.current!, html), [html])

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
