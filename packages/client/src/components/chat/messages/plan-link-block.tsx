import { NotebookPenIcon } from '@/components/ui/icons'

import { CollapsibleBlock } from './collapsible-block'

export type PlanLinkBlockProps = {
  status: 'draft' | 'approved'
}

/** Compact chip for a plan snapshot carried into the transcript. */
export function PlanLinkBlock({ status }: PlanLinkBlockProps) {
  return (
    <CollapsibleBlock
      data-slot='plan-link-block'
      title='Session plan snapshot'
      label={`Plan (${status})`}
      leadingIcon={
        <NotebookPenIcon className='text-muted-foreground size-3.5 shrink-0' />
      }
      collapsible={false}
      dense
      className='border-0'
      headerClassName='px-0'
    />
  )
}
