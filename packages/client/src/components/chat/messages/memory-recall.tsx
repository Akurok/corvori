import { Popover, RippleButton } from '@/components/ui'
import type { MemoryExcerpt } from '@cv/convex/validators/memories'

export function MemoryRecall({ records }: { records: MemoryExcerpt[] }) {
  return (
    <Popover>
      <Popover.Trigger
        render={
          <RippleButton
            variant='stealth'
            size={null}
            className='text-muted-foreground data-popup-open:bg-m3-surface-container-high -my-1 min-h-0 shrink-0 rounded-lg px-1.5 py-1 text-xs'
          />
        }
      >
        Recalled {records.length} {records.length === 1 ? 'memory' : 'memories'}
      </Popover.Trigger>
      <Popover.Content
        align='start'
        className='max-h-80 w-80 max-w-[90vw] overflow-y-auto'
      >
        <MemoryExcerptList records={records} />
      </Popover.Content>
    </Popover>
  )
}

export function MemoryExcerptList({ records }: { records: MemoryExcerpt[] }) {
  return (
    <ul className='divide-y' aria-label='Memory results'>
      {records.map(record => (
        <li
          key={record.id}
          dir='auto'
          className='py-2 text-sm wrap-anywhere whitespace-pre-wrap select-text'
        >
          {record.text}
        </li>
      ))}
    </ul>
  )
}
