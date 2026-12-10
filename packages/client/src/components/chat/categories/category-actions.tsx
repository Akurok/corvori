import { Button } from '@/components/ui/button'
import { DropdownMenu } from '@/components/ui/dropdown-menu'
import { cn } from '@/lib/utils'
import { EllipsisIcon, PencilIcon, TrashIcon } from '@/components/ui/icons'

import type { CategoryEditorState } from './category-editor'

type CategoryActionsProps = {
  id: string
  name: string
  triggerClassName?: string
  onEdit: (state: CategoryEditorState) => void
}

export function CategoryActions(
  { id, name, triggerClassName, onEdit }: CategoryActionsProps,
) {
  return (
    <DropdownMenu modal={false}>
      <DropdownMenu.Trigger
        render={
          <Button
            aria-label={`Manage ${name}`}
            className={cn(
              'text-muted-foreground hover:text-foreground focus-visible:text-foreground',
              triggerClassName,
            )}
            size='icon-sm'
            tabIndex={0}
            variant='stealth'
          />
        }
      >
        <EllipsisIcon />
      </DropdownMenu.Trigger>
      <DropdownMenu.Content align='end'>
        <DropdownMenu.Item onClick={() => onEdit({ action: 'rename', id, name })}>
          <PencilIcon aria-hidden />
          Rename category
        </DropdownMenu.Item>
        <DropdownMenu.Item
          variant='destructive'
          onClick={() => onEdit({ action: 'remove', id, name })}
        >
          <TrashIcon aria-hidden />
          Delete category
        </DropdownMenu.Item>
      </DropdownMenu.Content>
    </DropdownMenu>
  )
}
