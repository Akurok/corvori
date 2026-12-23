import { ListTodoIcon } from '@/components/ui/icons'
import { Popover } from '@/components/ui/popover'
import { useActiveSessionId } from '@/hooks/chat/session'
import { cn } from '@/lib/utils'
import { api } from '@cv/convex/_generated/api'
import type { Id } from '@cv/convex/_generated/dataModel'
import { useQuery } from 'convex/react'
import { useState } from 'react'

import { countCompleted, TodoList } from '../messages/tools/todo-block'

export function TodosWidget({ className }: { className?: string }) {
  const sessionId = useActiveSessionId() as Id<'sessions'> | null
  const [trackedSessionId, setTrackedSessionId] = useState(sessionId)
  const [open, setOpen] = useState(false)
  if (trackedSessionId !== sessionId) {
    setTrackedSessionId(sessionId)
    if (open) setOpen(false)
  }
  const todo = useQuery(api.todos.get, sessionId ? { sessionId } : 'skip')

  const items = todo?.items ?? []
  if (items.length === 0) return null

  const done = countCompleted(items)

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <Popover.Trigger
        className={cn(
          'text-muted-foreground hover:text-foreground focus-visible:ring-ring flex h-full cursor-pointer items-center gap-1 rounded-full px-2 outline-0 transition-colors focus-visible:ring-1',
          className,
        )}
        aria-label={`${done} of ${items.length} todos done`}
      >
        <ListTodoIcon className='size-4' />
        <span className='text-xs tabular-nums'>
          {done}/{items.length}
        </span>
      </Popover.Trigger>
      <Popover.Content align='start' side='top' className='w-72'>
        <Popover.Header>
          <Popover.Title>Todos</Popover.Title>
          <Popover.Description>
            {done} of {items.length} done
          </Popover.Description>
        </Popover.Header>

        <TodoList items={items} />
      </Popover.Content>
    </Popover>
  )
}
