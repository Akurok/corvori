import { cn } from '@/lib/utils'

/** Distinguishes unread activity from a currently streaming turn. */
export function SessionStatusDot({
  unread,
  streaming,
  className,
}: {
  unread: boolean
  streaming: boolean
  className?: string
}) {
  if (!unread && !streaming) return null

  const label = unread && streaming
    ? 'Unread, streaming'
    : unread
    ? 'Unread'
    : 'Streaming'
  return (
    <span
      role='img'
      aria-label={label}
      className={cn(
        'size-2 shrink-0 animate-pulse rounded-full',
        unread ? 'bg-primary' : 'bg-muted-foreground/40',
        className,
      )}
    />
  )
}
