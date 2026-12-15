import { Collapsible, useCollapsible } from '@/components/ui/collapsible'
import { describeShellDenial, rankShellDenials, type ShellDenial, shellDenialCategory } from '@cv/core/shell/retry'
import { aliasSessionPath } from '@cv/core/workspace/scoped-path'
import type { ReactNode } from 'react'

const INLINE_LIMIT = 2
const categories = [
  ['network', 'Network'],
  ['write', 'File writes'],
  ['read', 'File reads'],
] as const

type DenialsProps = {
  denials: ShellDenial[]
  sessionRoot?: string
}

export function SandboxDenialDetails({ denials, sessionRoot }: DenialsProps) {
  const ordered = rankShellDenials(denials)
  const remaining = ordered.slice(1)
  const files = remaining.every(denial => denial.access === 'filesystem')
  const unit = files ? 'file operations' : 'more'
  return (
    <ApprovalEvidence
      title='Sandbox blocked'
      count={ordered.length}
      more={`+${remaining.length} ${unit}`}
      preview={ordered.slice(0, ordered.length > INLINE_LIMIT ? 1 : INLINE_LIMIT)
        .map(denial => (
          <DenialRow key={describeShellDenial(denial)} {...{ denial, sessionRoot }} />
        ))}
    >
      {categories.map(([category, label]) => {
        const group = ordered.filter(denial => shellDenialCategory(denial) === category)
        if (!group.length) return null
        return (
          <div key={category} className='space-y-1'>
            <p className='text-foreground font-medium'>{label}</p>
            {group.map(denial => (
              <DenialRow key={describeShellDenial(denial)} {...{ denial, sessionRoot }} />
            ))}
          </div>
        )
      })}
    </ApprovalEvidence>
  )
}

function DenialRow(
  { denial, sessionRoot }: { denial: ShellDenial; sessionRoot?: string },
) {
  const target = denial.access === 'filesystem' && denial.target
    ? aliasSessionPath(denial.target, sessionRoot)
    : denial.target
  return (
    <div className='flex flex-wrap items-baseline gap-x-1.5'>
      <span>{denial.operation}</span>
      {target && <code className='text-foreground min-w-0 break-all'>{target}</code>}
    </div>
  )
}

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
