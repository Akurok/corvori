import { RippleButton } from '@/components/ui'
import { ArrowLeftIcon } from '@/components/ui/icons'
import { sessionPath } from '@/lib/chat/paths'
import type { Doc } from '@cv/convex/_generated/dataModel'
import { useLocation } from 'wouter'

export function SubagentBanner({
  parent,
  title,
}: {
  parent: NonNullable<Doc<'sessions'>['parent']>
  title?: string
}) {
  const [, navigate] = useLocation()

  return (
    <div
      data-slot='subagent-banner'
      className='bg-m3-surface-container-low pointer-events-auto mb-2 flex w-full items-center gap-3 rounded-xl border py-1 pr-1 pl-4'
    >
      <span className='text-muted-foreground truncate text-xs' title={title}>
        {title}
      </span>
      <RippleButton
        className='ml-auto shrink-0'
        variant='stealth'
        size='sm'
        onClick={() => navigate(sessionPath(parent.sessionId))}
      >
        <ArrowLeftIcon /> Back to parent
      </RippleButton>
    </div>
  )
}
