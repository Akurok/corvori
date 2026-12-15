import { Collapsible } from '@/components/ui/collapsible'
import type { ApprovalGrantDetails as Grant } from '@cv/core/approval-presentation'

export function ApprovalGrantDetails({ details }: { details: Grant }) {
  return (
    <Collapsible>
      <Collapsible.Trigger
        size='sm'
        className='text-muted-foreground w-fit gap-2 rounded-md text-xs'
        onClick={(event) => event.stopPropagation()}
      >
        Session approval details
      </Collapsible.Trigger>
      <Collapsible.Content
        className='text-muted-foreground text-xs'
        unmountOnClose
      >
        <p>{details.description}</p>
        {!!details.values?.length && (
          <div className='max-h-40'>
            {details.values.map((value, index) => (
              <code className='text-foreground break-all whitespace-pre-wrap'>
                {value}
                {index < details.values!.length - 1 && ', '}
              </code>
            ))}
          </div>
        )}
      </Collapsible.Content>
    </Collapsible>
  )
}
