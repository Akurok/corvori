import { Popover } from '@/components/ui'
import type { MemoryExcerpt } from '@cv/convex/validators/memories'

export function MemoryRecall({ records }: { records: MemoryExcerpt[] }) {
  return (
    <Popover>
      <Popover.Trigger className='text-muted-foreground hover:text-foreground shrink-0 rounded px-1 text-xs'>
        Recalled {records.length} {records.length === 1 ? 'memory' : 'memories'}
      </Popover.Trigger>
      <Popover.Content
        align='start'
        className='max-h-80 w-80 max-w-[90vw] overflow-y-auto'
      >
        <ul className='divide-y'>
          {records.map(record => (
            <li
              key={record.id}
              className='py-2 text-sm wrap-anywhere whitespace-pre-wrap'
            >
              {record.text}
            </li>
          ))}
        </ul>
      </Popover.Content>
    </Popover>
  )
}
