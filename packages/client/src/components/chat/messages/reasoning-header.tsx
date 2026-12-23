import { Accordion, RippleButton } from '@/components/ui'
import { useCollapsible } from '@/hooks/chat/collapsible'
import { useReasoningGroupLabel } from '@/hooks/chat/reasoning-label'
import type { MessageRow } from '@/lib/chat/rows'
import { cn } from '@/lib/utils'
import { type ReactNode, useId, useMemo } from 'react'

import { CollapsibleContent } from './collapsible-block'
import { HeaderThoughtMenu } from './context-menu/header-thought-menu'
import type { HeaderThought } from './header-thoughts'
import { MessageHeader, type MessageHeaderProps } from './message-header'
import { useMessageHighlightRef } from './message-highlight-context'
import { useMessageList } from './message-list/message-list-context'
import { ReasoningReader } from './reasoning-reader'

type ReasoningProps = {
  openKey: string
  row: MessageRow
  thoughts: readonly HeaderThought[]
}

type Disclosure = {
  open: boolean
  trigger: ReactNode
  body: ReactNode
  surfaceRef: React.Ref<HTMLDivElement>
}

export type ReasoningHeaderProps = ReasoningProps & MessageHeaderProps

export function ReasoningHeader(
  { row, thoughts, openKey, ...header }: ReasoningHeaderProps,
) {
  return (
    <ReasoningDisclosure row={row} openKey={openKey} thoughts={thoughts}>
      {({ open, trigger, body, surfaceRef }) => (
        <div
          ref={surfaceRef}
          data-slot='reasoning-surface'
          data-open={open}
          className='data-[open=true]:bg-m3-surface-container-low data-[open=true]:ring-border w-full rounded-2xl ring-1 ring-transparent transition-[padding,box-shadow,background-color] duration-200 ease-in-out ring-inset data-[open=true]:px-(--message-background-padding-inline) data-[open=true]:pt-(--message-background-padding-block-start) data-[open=true]:pb-(--message-background-padding-block-end) motion-reduce:transition-none'
        >
          <MessageHeader {...header} gutter extra={trigger} />
          {body}
        </div>
      )}
    </ReasoningDisclosure>
  )
}

type DisclosureProps = ReasoningProps & {
  children: (disclosure: Disclosure) => ReactNode
}

/** Shares the reader and its controls between sender and summary headings. */
export function ReasoningDisclosure(
  { row, openKey, thoughts, children }: DisclosureProps,
) {
  const id = useId()
  const [expanded, setExpanded] = useCollapsible(openKey)
  const list = useMessageList()
  const visible = useMemo(() => thoughts.filter(({ part }) => part.text.trim()), [
    thoughts,
  ])
  const primary = visible.at(-1) ?? thoughts.at(-1)!
  const open = expanded && visible.length > 0
  const wholeSurface = open && visible.length === 1 && !row.summary
  const target = {
    messageId: primary.message.id,
    segmentIndex: primary.segmentIndex,
    groupIndex: primary.groupIndex,
    surface: 'header' as const,
  }
  const surfaceRef = useMessageHighlightRef(wholeSurface ? target : null)
  const toggleRef = useMessageHighlightRef(
    wholeSurface ? null : { ...target, fit: 'surface' },
  )
  const multiple = visible.length > 1

  function toggle() {
    list?.onLayoutChange()
    setExpanded(!open)
  }

  // Keep all thoughts in the trigger so empty streaming thoughts still show "Thinking…".
  const trigger = (
    <HeaderThoughtMenu
      {...primary}
      row={row}
      allowDelete={!multiple}
      copyText={multiple
        ? () => visible.map(({ part }) => part.text).join('\n\n')
        : undefined}
    >
      <ReasoningTrigger
        ref={toggleRef}
        thoughts={thoughts}
        open={open}
        id={id}
        summary={row.summary}
        toggle={visible.length ? toggle : undefined}
      />
    </HeaderThoughtMenu>
  )

  const body = (
    <CollapsibleContent open={open} id={id}>
      {visible.length > 0 && (
        <ReasoningReader
          key={openKey}
          openKey={openKey}
          open={open}
          row={row}
          thoughts={visible}
        />
      )}
    </CollapsibleContent>
  )
  return children({ open, trigger, body, surfaceRef })
}

type TriggerProps = {
  thoughts: readonly HeaderThought[]
  id: string
  ref: React.Ref<HTMLButtonElement>
  open: boolean
  summary?: boolean
  toggle?: () => void
}

function ReasoningTrigger({ thoughts, id, ref, open, summary, toggle }: TriggerProps) {
  const parts = useMemo(() => thoughts.map(({ part }) => part), [thoughts])
  const { label, isStreaming } = useReasoningGroupLabel(parts)
  return (
    <RippleButton
      ref={ref}
      variant={toggle ? 'stealth' : 'plain'}
      size={null}
      onClick={toggle}
      disabled={!toggle}
      aria-expanded={open}
      aria-controls={toggle ? id : undefined}
      aria-label={summary ? 'Toggle summary thinking' : 'Toggle latest thinking'}
      data-slot='reasoning-highlight'
      className='-mx-1.5 -my-1 flex min-h-0 min-w-0 shrink items-center justify-start gap-0 overflow-clip rounded-lg px-1.5 py-1 text-left'
    >
      <span
        className={cn('min-w-0 text-xs wrap-anywhere',
          isStreaming ? 'text-shimmer' : 'text-muted-foreground',
          summary && open && 'text-primary')}
      >
        {label}
      </span>
      {toggle && (
        <span
          className={cn('shrink-0', summary ? 'ml-1' : 'chat-reasoning-header-chevron')}
        >
          <Accordion.Icon
            aria-hidden
            isExpanded={open}
            className='text-muted-foreground size-3.5 shrink-0'
          />
        </span>
      )}
    </RippleButton>
  )
}
