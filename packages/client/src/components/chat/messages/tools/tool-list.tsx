import { cn } from '@/lib/utils'
import type { ComponentProps } from 'react'

/** Draws the shared tree layout for grouped tool calls. */
export function ToolList({ className, ...props }: ComponentProps<'ul'>) {
  return <ul className={cn('chat-tool-list', className)} {...props} />
}

export function ToolListItem({ className, ...props }: ComponentProps<'li'>) {
  return (
    <li
      className={cn('chat-tool-list-item relative min-w-0 text-xs', className)}
      {...props}
    />
  )
}
