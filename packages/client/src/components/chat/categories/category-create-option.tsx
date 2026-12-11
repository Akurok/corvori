import { Button, type ButtonProps } from '@/components/ui/button'
import { FolderPlusIcon } from '@/components/ui/icons'

type CategoryCreateOptionProps = Pick<ButtonProps, 'ref' | 'onClick'> & {
  name: string
  pending: boolean
}

export function CategoryCreateOption(
  { name, pending, ...props }: CategoryCreateOptionProps,
) {
  return (
    <Button
      {...props}
      className='text-foreground w-full justify-start rounded-sm px-2 py-2 text-left font-normal whitespace-normal'
      disabled={pending}
      size={null}
      tabIndex={0}
      variant='stealth'
      onKeyDown={(event) => {
        // Let the button handle Enter inside the combobox.
        if (event.key === 'Enter') event.stopPropagation()
      }}
    >
      <FolderPlusIcon />
      <span className='min-w-0 wrap-anywhere'>
        {pending ? 'Creating…' : `Create ${name}`}
      </span>
    </Button>
  )
}
