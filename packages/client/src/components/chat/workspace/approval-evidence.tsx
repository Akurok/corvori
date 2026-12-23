import { Collapsible, useCollapsible } from '@/components/ui/collapsible'
import type { ReactNode } from 'react'

const INLINE_LIMIT = 2
export function ApprovalPathDetails({ paths }: { paths: string[] }) {
  const rows = paths.map(path => (
    <code key={path} className='text-foreground block break-all'>{path}</code>
  ))
  return (
    <ApprovalEvidence
      title='Paths requiring approval'
      count={rows.length}
      more={`+${rows.length - 1} more`}
      preview={rows.slice(0, rows.length > INLINE_LIMIT ? 1 : INLINE_LIMIT)}
    >
      {rows}
    </ApprovalEvidence>
  )
}

type EvidenceProps = {
  title: string
  count: number
  more: string
  preview: ReactNode
  children: ReactNode
}

function ApprovalEvidence({ title, count, more, preview, children }: EvidenceProps) {
  const canExpand = count > INLINE_LIMIT
  return (
    <Collapsible className='text-muted-foreground ml-6 rounded-none text-xs'>
      <div className='flex flex-wrap items-baseline gap-x-2 gap-y-1'>
        <span className='text-foreground font-medium'>{title}</span>
        <div className='min-w-0 space-y-0.5'>{preview}</div>
        {canExpand && <span>{more}</span>}
        {canExpand && <EvidenceToggle title={title} />}
      </div>
      {canExpand && (
        <Collapsible.Content
          className='max-h-40 gap-2 overflow-y-auto px-0 py-1.5'
          unmountOnClose
        >
          {children}
        </Collapsible.Content>
      )}
    </Collapsible>
  )
}

function EvidenceToggle({ title }: { title: string }) {
  const { isOpen } = useCollapsible()
  return (
    <Collapsible.HoverTrigger
      className='inline-flex h-6 w-auto gap-1 px-1 text-xs'
      aria-label={`${isOpen ? 'Show fewer' : 'Show all'} · ${title}`}
    >
      {isOpen ? 'Show fewer' : 'Show all'}
    </Collapsible.HoverTrigger>
  )
}
