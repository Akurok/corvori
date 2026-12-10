import { Input } from '@/components/ui/input'
import { RippleButton } from '@/components/ui/ripple-button'
import { extractErrorMessage } from '@/lib/errors'
import { cn } from '@/lib/utils'
import type { CategoryEdit } from '@cv/convex/validators/userCategories'
import { useState } from 'react'

export type CategoryEditorState = {
  action: 'rename' | 'remove'
  id: string
  name: string
}

type CategoryEditorProps = {
  state: CategoryEditorState
  save: (edit: CategoryEdit) => Promise<void>
  close: () => void
  className?: string
}

export function CategoryEditor({ state, save, close, className }: CategoryEditorProps) {
  const [name, setName] = useState(state.name)
  const [error, setError] = useState('')
  const [pending, setPending] = useState(false)
  const removing = state.action === 'remove'

  async function submit(event: React.FormEvent) {
    event.preventDefault()
    event.stopPropagation()
    if (pending) return
    const edit = state.action === 'rename'
      ? { action: state.action, id: state.id, name }
      : { action: state.action, id: state.id }
    setPending(true)
    try {
      await save(edit)
      close()
    } catch (reason) {
      setError(extractErrorMessage(reason, 'Could not save the category'))
      setPending(false)
    }
  }

  return (
    <form
      className={cn('grid shrink-0 gap-2', className)}
      onSubmit={(event) => void submit(event)}
    >
      {removing
        ? <p>Delete {state.name}? Its items will move to Uncategorized.</p>
        : (
          <Input
            aria-label='New category name'
            autoFocus
            className='bg-transparent'
            maxLength={64}
            onValueChange={setName}
            placeholder='Category name'
            value={name}
          />
        )}
      {error && <p className='text-destructive text-xs' role='alert'>{error}</p>}
      <div className='flex justify-end gap-1'>
        <RippleButton variant='stealth' onClick={close}>Cancel</RippleButton>
        <RippleButton
          disabled={pending || (!removing && !name.trim())}
          type='submit'
          variant={removing ? 'destructive' : 'primary'}
        >
          {removing ? 'Delete category' : 'Save category'}
        </RippleButton>
      </div>
    </form>
  )
}
