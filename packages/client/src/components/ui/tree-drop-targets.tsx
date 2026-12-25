import { cn } from '@/lib/utils'
import { useDroppable } from '@dnd-kit/core'

const placements = {
  before: 'top-0 h-1/4',
  inside: 'top-1/4 h-1/2',
  after: 'bottom-0 h-1/4',
} as const

export type TreePlacement = keyof typeof placements

type Props = {
  id: string
  data: Record<string, unknown>
  disabled?: boolean
}

/** Use the edges for sibling insertion and the center for nesting. */
export function TreeDropTargets(props: Props) {
  return (Object.keys(placements) as TreePlacement[]).map(placement => (
    <DropZone key={placement} {...props} placement={placement} />
  ))
}

function DropZone(
  { id, data, disabled, placement }: Props & { placement: TreePlacement },
) {
  const { setNodeRef } = useDroppable({
    id: id + ':' + placement,
    data: { ...data, placement },
    disabled,
  })
  return (
    <div
      ref={setNodeRef}
      className={cn('pointer-events-none absolute inset-x-0 z-10', placements[placement])}
    />
  )
}
