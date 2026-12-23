import { RotateCcwIcon } from '@/components/ui/icons'
import { RippleButton } from '@/components/ui/ripple-button'
import { getToolErrorText, getToolStatus } from '@/lib/chat/parts'
import { mountVisualization } from '@/lib/chat/visualize-document'
import { VISUALIZE_TOOL_NAME } from '@cv/core/tool-names'
import { type VisualizeInput, visualizeInput } from '@cv/core/types/visualize'
import { useLayoutEffect, useRef, useState } from 'react'

import { ToolIcon } from './tool-icon'
import type { ToolRendererProps } from './tool-part-block'

export function VisualizeBlock({ part, forceError }: ToolRendererProps) {
  const status = getToolStatus(part)
  if (forceError || status === 'error') {
    return (
      <VisualizeStatus
        error={getToolErrorText(part) || 'Visualization was not published.'}
      />
    )
  }
  if (status !== 'complete') return <VisualizeStatus />

  const output = part.output as { published?: boolean } | null
  const input = visualizeInput.safeParse(part.input)
  if (!input.success || output?.published !== true) {
    return <VisualizeStatus error='Visualization unavailable.' />
  }

  return (
    <figure
      className='chat-block-inset-surface m-0 w-full min-w-0 px-4 pt-2 pb-4'
      data-tool-call-id={part.toolCallId}
    >
      <Visualization {...input.data} />
    </figure>
  )
}

function VisualizeStatus({ error }: { error?: string }) {
  return (
    <p role='status' className='flex items-center gap-2 text-xs'>
      <ToolIcon name={VISUALIZE_TOOL_NAME} />
      {error
        ? <span className='text-destructive wrap-anywhere'>{error}</span>
        : <span className='text-shimmer'>Preparing visualization…</span>}
    </p>
  )
}

function Visualization({ title, html }: VisualizeInput) {
  const [revision, setRevision] = useState(0)
  return (
    <>
      <figcaption className='mb-2 flex items-center gap-2 text-sm font-medium'>
        <ToolIcon name={VISUALIZE_TOOL_NAME} />
        <span className='min-w-0 grow wrap-anywhere'>{title}</span>
        <RippleButton
          variant='stealth'
          size='icon-sm'
          className='text-muted-foreground -mr-2'
          title='Reset visualization'
          aria-label={`Reset visualization: ${title}`}
          onClick={() => setRevision((value) => value + 1)}
        >
          <RotateCcwIcon className='size-3.5' />
        </RippleButton>
      </figcaption>
      <VisualizeFrame key={revision} title={title} html={html} />
    </>
  )
}

function VisualizeFrame({ title, html }: VisualizeInput) {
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
