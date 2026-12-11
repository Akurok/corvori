import { Accordion } from '@/components/ui/accordion'
import { Collapsible, useCollapsible } from '@/components/ui/collapsible'
import { RippleButton, type RippleButtonProps } from '@/components/ui/ripple-button'
import type { ScrollLayoutAnchor } from '@/lib/scroll-layout'
import { cn } from '@/lib/utils'
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'

import { useGrowOnly } from './grow-only'
import { useMessageList, usePendingMessageLayout } from './message-list/message-list-context'

export type CollapsibleBlockProps = React.ComponentPropsWithoutRef<'div'> & {
  label: React.ReactNode
  leadingIcon?: React.ReactNode
  actions?: React.ReactNode
  canExpand?: boolean
  /** When false, the body is always shown and the header is non-interactive. */
  collapsible?: boolean
  /** Animate the label with a shimmer. */
  shimmer?: boolean
  /** The bordered surface expands its padding. Inset rows start indented. */
  surface?: boolean | 'inset' | 'inset-row'
  /** Compact header height and no outer margin, for stacking inside a group. */
  dense?: boolean
  defaultOpen?: boolean
  open?: boolean
  onOpenChange?: (open: boolean) => void
  expansionAnchor?: ScrollLayoutAnchor
  footer?: React.ReactNode
  headerClassName?: string
  triggerClassName?: string
  bodyClassName?: string
  labelClassName?: string
  /** Keep the expand chevron visible even when the header is not hovered. */
  alwaysShowChevron?: boolean
  /** Make the chevron icon absolutely positioned on the right. */
  floatingChevron?: boolean
  /** Replaces the expand toggle as the header click action (hides the chevron). */
  onLabelClick?: () => void
}

export function CollapsibleBlock({
  label,
  leadingIcon,
  actions,
  canExpand = true,
  collapsible = true,
  shimmer = false,
  surface = false,
  dense = false,
  defaultOpen = false,
  open,
  onOpenChange,
  expansionAnchor,
  footer,
  className,
  headerClassName,
  triggerClassName,
  bodyClassName,
  labelClassName,
  alwaysShowChevron,
  floatingChevron,
  onLabelClick,
  children,
  ...rest
}: CollapsibleBlockProps) {
  const contentId = useId()
  const messageList = useMessageList()
  const releaseHeight = useGrowOnly()?.release

  // Re-measure retained row heights when the header density changes.
  useLayoutEffect(() => {
    releaseHeight?.()
  }, [dense, releaseHeight])

  const insetRow = surface === 'inset-row' || surface === true
  const insetSurface = surface === 'inset' || insetRow
  const rowMinH = dense ? undefined : 'min-h-9'
  const body = children && (
    <div
      className={cn(
        collapsible ? 'chat-block-body' : 'chat-block-list',
        insetSurface && 'chat-block-body-inset',
        bodyClassName,
      )}
    >
      {children}
    </div>
  )

  const shellClassName = cn(
    'group w-full min-w-0 rounded-none border border-transparent motion-safe:transition-[background-color,border-color,border-radius,box-shadow]',
    surface
      && 'data-[open=true]:bg-m3-surface-container-low data-[open=true]:border-border rounded-2xl',
    insetSurface
      && 'chat-block-inset data-[open=true]:rounded-(--work-surface-radius) motion-safe:transition-[--work-surface-expansion,background-color,border-color,border-radius,box-shadow] motion-safe:duration-200 motion-safe:ease-in-out',
    insetSurface
      && surface !== true
      && 'data-[open=true]:inset-ring-border rounded-none border-0 data-[open=true]:inset-ring',
    insetRow && 'chat-block-inset-row',
    className,
  )

  if (!collapsible) {
    return (
      <>
        <div className={insetSurface ? 'flow-root' : undefined}>
          <div
            data-open={!insetSurface || Boolean(body)}
            className={shellClassName}
            {...rest}
          >
            <div
              className={cn(
                'flex items-center',
                insetSurface && !insetRow ? 'p-0' : 'px-(--work-body-padding)',
                rowMinH,
                headerClassName,
              )}
            >
              <Header
                leadingIcon={leadingIcon}
                label={label}
                shimmer={shimmer}
                dense={dense}
                labelClassName={labelClassName}
              />
              {actions}
            </div>
            {body}
          </div>
        </div>
        {footer}
      </>
    )
  }

  return (
    <>
      <div className={insetSurface ? 'flow-root' : undefined}>
        <Collapsible
          defaultOpen={defaultOpen}
          open={open}
          onOpenChange={(next) => {
            messageList?.onLayoutChange(next ? expansionAnchor : undefined)
            onOpenChange?.(next)
          }}
          className={shellClassName}
          {...rest}
        >
          <div
            className={cn(
              'chat-block-header flex min-w-0 items-center',
              !insetSurface && 'px-(--work-body-padding)',
              rowMinH,
              headerClassName,
            )}
          >
            <Trigger
              className={triggerClassName}
              contentId={contentId}
              leadingIcon={leadingIcon}
              label={label}
              canExpand={canExpand}
              shimmer={shimmer}
              labelClassName={labelClassName}
              alwaysShowChevron={alwaysShowChevron}
              floatingChevron={floatingChevron}
              onLabelClick={onLabelClick}
            />
            {actions}
          </div>
          <Content id={contentId}>{body}</Content>
        </Collapsible>
      </div>
      {footer}
    </>
  )
}

type LabelProps = {
  leadingIcon?: React.ReactNode
  label: React.ReactNode
  shimmer?: boolean
  className?: string
}

function Label({ leadingIcon, label, shimmer, className }: LabelProps) {
  return (
    <>
      {leadingIcon}
      <span
        className={cn(
          'min-w-0 truncate text-xs',
          shimmer ? 'text-shimmer' : 'text-muted-foreground',
          className,
        )}
      >
        {label}
      </span>
    </>
  )
}

function Header({
  leadingIcon,
  label,
  shimmer,
  dense,
  labelClassName,
}: {
  leadingIcon?: React.ReactNode
  label: React.ReactNode
  shimmer?: boolean
  dense?: boolean
  labelClassName?: string
}) {
  return (
    <div
      className={cn(
        'flex min-w-0 grow items-center gap-2',
        dense ? 'chat-work-header' : 'min-h-9 py-2',
      )}
    >
      <Label
        leadingIcon={leadingIcon}
        label={label}
        shimmer={shimmer}
        className={labelClassName}
      />
    </div>
  )
}

export type CollapsibleTriggerProps =
  & Omit<RippleButtonProps, 'children' | 'size' | 'variant'>
  & {
    leadingIcon?: React.ReactNode
    label: React.ReactNode
    isOpen: boolean
    showChevron?: boolean
    shimmer?: boolean
    labelClassName?: string
    alwaysShowChevron?: boolean
    floatingChevron?: boolean
  }

/** Shared collapsible row trigger button with leading icon, label, and chevron. */
export function CollapsibleTrigger({
  className,
  leadingIcon,
  label,
  isOpen,
  showChevron = true,
  shimmer,
  labelClassName,
  alwaysShowChevron,
  floatingChevron,
  ...props
}: CollapsibleTriggerProps) {
  return (
    <RippleButton
      variant='stealth'
      size='sm'
      aria-expanded={showChevron ? isOpen : undefined}
      className={cn(
        'w-full min-w-0 shrink grow justify-start gap-2 rounded-lg text-left focus-visible:ring-inset has-[>svg]:px-(--work-body-padding)',
        floatingChevron && 'relative',
        className,
      )}
      {...props}
    >
      <Label
        leadingIcon={leadingIcon}
        label={label}
        shimmer={shimmer}
        className={labelClassName}
      />
      {showChevron && (
        <Accordion.Icon
          aria-hidden
          isExpanded={isOpen}
          className={cn(
            !alwaysShowChevron && 'chat-collapsible-chevron',
            'text-muted-foreground shrink-0',
            alwaysShowChevron && 'size-3.5',
            floatingChevron && 'absolute right-1',
          )}
        />
      )}
    </RippleButton>
  )
}

type TriggerProps = {
  className?: string
  contentId: string
  leadingIcon?: React.ReactNode
  label: React.ReactNode
  canExpand: boolean
  shimmer?: boolean
  labelClassName?: string
  alwaysShowChevron?: boolean
  floatingChevron?: boolean
  onLabelClick?: () => void
}

function Trigger({
  contentId,
  canExpand,
  onLabelClick,
  ...props
}: TriggerProps) {
  const { isOpen, toggle } = useCollapsible()
  const showChevron = canExpand && !onLabelClick

  return (
    <CollapsibleTrigger
      data-block-trigger=''
      isOpen={isOpen}
      showChevron={showChevron}
      aria-controls={showChevron ? contentId : undefined}
      onClick={onLabelClick ?? (canExpand ? toggle : undefined)}
      {...props}
    />
  )
}

function Content({ id, children }: { id: string; children?: React.ReactNode }) {
  const { isOpen } = useCollapsible()
  return (
    <CollapsibleContent open={isOpen} id={id}>
      {children}
    </CollapsibleContent>
  )
}

export type CollapsibleContentProps = {
  open: boolean
  id?: string
  children?: React.ReactNode
}

/** Smoothly expands and collapses block content while keeping layout tracking in sync. */
export function CollapsibleContent({
  open,
  id,
  children,
}: CollapsibleContentProps) {
  const contentRef = useRef<HTMLDivElement>(null)
  const [present, setPresent] = useState(open)
  const [expanded, setExpanded] = useState(open)
  const beginShrink = useGrowOnly()?.beginShrink

  usePendingMessageLayout(present && !open)
  useOpeningLayout(open, expanded, contentRef)

  useLayoutEffect(() => {
    if (open || !present) return
    const finishShrink = beginShrink?.()
    let cancelled = false
    void waitForBlockAnimations(contentRef.current).then(() => {
      if (!cancelled) setPresent(false)
    })
    return () => {
      cancelled = true
      finishShrink?.()
    }
  }, [open, present, beginShrink])

  if (open && !present) setPresent(true)
  if (!open && expanded) setExpanded(false)

  useEffect(() => {
    if (!open) return
    const frame = requestAnimationFrame(() => setExpanded(true))
    return () => cancelAnimationFrame(frame)
  }, [open])

  if (!present) return null

  return (
    <div
      ref={contentRef}
      id={id}
      inert={!open}
      aria-hidden={!open || undefined}
      className={cn(
        'grid transition-[grid-template-rows,opacity] duration-200 ease-in-out motion-reduce:transition-none',
        expanded ? 'opacity-100' : 'pointer-events-none opacity-0',
      )}
      style={{ gridTemplateRows: expanded ? '1fr' : '0fr' }}
    >
      <div className='min-h-0 min-w-0 overflow-clip'>{children}</div>
    </div>
  )
}

/** Holds the viewport from the opening commit through the height transition. */
function useOpeningLayout(
  isOpen: boolean,
  expanded: boolean,
  contentRef: React.RefObject<HTMLDivElement | null>,
) {
  const trackPendingLayout = useMessageList()?.trackPendingLayout

  useLayoutEffect(() => {
    if (!isOpen || !trackPendingLayout) return
    const done = trackPendingLayout()
    if (expanded) void waitForBlockAnimations(contentRef.current).then(done)
    return done
  }, [isOpen, expanded, contentRef, trackPendingLayout])
}

const SURFACE_SIZE_TRANSITIONS = new Set([
  '--work-surface-expansion',
  'padding-top',
  'padding-bottom',
  'padding-left',
  'padding-right',
])

/** Waits for the body and its surrounding padding to finish changing size. */
function waitForBlockAnimations(content: HTMLElement | null) {
  if (!content) return Promise.resolve()
  const padding = content.parentElement?.getAnimations().filter((animation) => {
    return (
      animation instanceof CSSTransition
      && SURFACE_SIZE_TRANSITIONS.has(animation.transitionProperty)
    )
  }) ?? []
  const animations = [...content.getAnimations(), ...padding]
  return Promise.allSettled(animations.map((animation) => animation.finished))
}
