import { ChevronDownIcon } from '@/components/ui/icons'
import { RippleButton } from '@/components/ui/ripple-button'
import { useCollapsible } from '@/hooks/chat/collapsible'
import { useElementHeight } from '@/hooks/measure'
import { cn } from '@/lib/utils'
import { type ComponentPropsWithRef, type ReactNode, useId, useLayoutEffect, useRef } from 'react'

import { CollapsibleTrigger } from './collapsible-block'
import { useGrowOnly } from './grow-only'
import { useMessageList } from './message-list/message-list-context'

const PREVIEW_HEIGHT = 104

type TranscriptPreviewProps = ComponentPropsWithRef<'div'> & {
  openKey: string
  label: string
  leadingIcon: ReactNode
  shimmer?: boolean
  headerAction?: ReactNode
  belowHeader?: ReactNode
  footerAction?: ReactNode
  forceOpen?: boolean
}

/** Shows the opening lines of a transcript document with shared expand controls. */
export function TranscriptPreview({
  openKey,
  label,
  leadingIcon,
  shimmer,
  headerAction,
  belowHeader,
  footerAction,
  forceOpen = false,
  children,
  className,
  ...props
}: TranscriptPreviewProps) {
  const [expanded, setOpen] = useCollapsible(openKey)
  const open = expanded || forceOpen
  const [bodyRef, bodyHeight] = useElementHeight<HTMLDivElement>()
  const contentId = useId()
  const list = useMessageList()
  const contentRef = usePreviewLayout(open)
  const canExpand = bodyHeight > PREVIEW_HEIGHT && !forceOpen
  const clipped = bodyHeight > PREVIEW_HEIGHT && !open
  const action = open ? 'Collapse' : 'Expand'

  function setExpanded(next: boolean) {
    list?.onLayoutChange(next ? 'top' : undefined)
    setOpen(next)
  }

  return (
    <div
      {...props}
      data-open={open && canExpand}
      className={cn(
        'chat-transcript-preview chat-block-inset chat-block-inset-surface w-full min-w-0',
        className,
      )}
    >
      <div className='flex items-center justify-between gap-2'>
        <CollapsibleTrigger
          data-block-trigger=''
          className={cn('disabled:opacity-100', headerAction && 'w-auto grow-0')}
          label={label}
          leadingIcon={leadingIcon}
          isOpen={open}
          shimmer={shimmer}
          showChevron={canExpand}
          disabled={!canExpand}
          aria-controls={canExpand ? contentId : undefined}
          onClick={() => setExpanded(!open)}
        />
        {headerAction}
      </div>
      {belowHeader}
      <div
        ref={contentRef}
        id={contentId}
        className={cn(
          'overflow-clip motion-safe:transition-[max-height] motion-safe:duration-200',
          clipped && 'chat-transcript-preview-fade',
        )}
        style={{ maxHeight: open && bodyHeight ? bodyHeight : PREVIEW_HEIGHT }}
        onFocusCapture={(event) => {
          if (clipped && event.target.matches(':focus-visible')) setExpanded(true)
        }}
      >
        <div ref={bodyRef} className='chat-block-body-inset flow-root'>
          {children}
        </div>
      </div>
      {(footerAction || canExpand) && (
        <div className='flex items-center gap-2 pb-2'>
          {footerAction}
          {canExpand && (
            <RippleButton
              aria-controls={contentId}
              aria-expanded={open}
              variant='stealth'
              size='sm'
              className='text-muted-foreground ml-auto'
              onClick={() => setExpanded(!open)}
            >
              {action}
              <ChevronDownIcon
                aria-hidden
                className={cn('size-3.5', open && 'rotate-180')}
              />
            </RippleButton>
          )}
        </div>
      )}
    </div>
  )
}

/** Keeps viewport anchoring and retained row heights in sync with the preview. */
function usePreviewLayout(open: boolean) {
  const ref = useRef<HTMLDivElement>(null)
  const trackPendingLayout = useMessageList()?.trackPendingLayout
  const beginShrink = useGrowOnly()?.beginShrink

  useLayoutEffect(() => {
    const animations = ref.current?.getAnimations() ?? []
    const finishShrink = open ? undefined : beginShrink?.()
    const finishLayout = animations.length ? trackPendingLayout?.() : undefined
    const finish = () => {
      finishShrink?.()
      finishLayout?.()
    }
    void Promise.allSettled(animations.map((animation) => animation.finished)).then(
      finish,
    )
    return finish
  }, [open, beginShrink, trackPendingLayout])

  return ref
}
