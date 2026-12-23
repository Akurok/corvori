import { cn } from '@/lib/utils'

import { RippleButton } from '../../ui'

type PickerReviewButtonProps = {
  kind: 'approval' | 'answer'
  onClick: () => void
  compact?: boolean
  className?: string
}

export function PickerReviewButton({
  kind,
  onClick,
  compact = false,
  className,
}: PickerReviewButtonProps) {
  const approval = kind === 'approval'
  const notice = approval
    ? 'Agent is waiting for a decision'
    : 'Agent is waiting for an answer'

  return (
    <div
      data-slot={approval ? 'review-approval' : 'review-questions'}
      className={cn('flex items-center justify-between gap-2', className)}
    >
      <span
        role='status'
        className={compact ? 'sr-only' : 'text-muted-foreground text-xs'}
      >
        {notice}
      </span>
      <RippleButton
        size='sm'
        variant='tertiary'
        title={compact ? notice : undefined}
        onMouseDown={(event) => event.preventDefault()}
        onClick={onClick}
      >
        {approval ? 'Review approval' : 'Review questions'}
      </RippleButton>
    </div>
  )
}
