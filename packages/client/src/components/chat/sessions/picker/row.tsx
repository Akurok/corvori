import type { CategoryEditorState } from '@/components/chat/categories/category-editor'
import { CategoryPicker } from '@/components/chat/categories/category-picker'
import { CheckIcon, FolderCogIcon, PinIcon } from '@/components/ui/icons'
import { Popover } from '@/components/ui/popover'
import { RippleButton } from '@/components/ui/ripple-button'
import { toastError } from '@/lib/notifications'
import { cn } from '@/lib/utils'
import type { api } from '@cv/convex/_generated/api'
import type { ItemEdit, PickerItemPreferences, PickerOrganization } from '@cv/convex/validators/userCategories'
import type { ReactMutation } from 'convex/react'

import { AgentItemLabel } from '../agent-combobox'
import type { PickerEntry } from './groups'
import { PickerModelIcon } from './model-icon'

type ChoiceProps = {
  entry: PickerEntry
  selected: boolean
  subtitle?: string
  pending: boolean
  onSelect: () => void
}

type RowActionsProps = {
  entry: PickerEntry
  preference?: PickerItemPreferences
  categories: PickerOrganization['categories']
  onEdit: (editor: CategoryEditorState) => void
  editItem: ReactMutation<typeof api.settings.editUserCategoryItem>
}

export function PickerRow({
  categories,
  preference,
  onEdit,
  editItem,
  ...choice
}: ChoiceProps & RowActionsProps) {
  return (
    <div
      className={cn(
        'composer-picker-row flex rounded-lg transition-colors',
        choice.selected
          ? 'bg-primary/10 hover:bg-primary/15 focus-within:bg-primary/15'
          : 'hover:bg-m3-surface-container-high focus-within:bg-m3-surface-container-high',
      )}
    >
      <PickerChoice {...choice} />
      <RowActions
        entry={choice.entry}
        categories={categories}
        preference={preference}
        onEdit={onEdit}
        editItem={editItem}
      />
    </div>
  )
}

function RowActions(
  { entry, categories, preference, onEdit, editItem }: RowActionsProps,
) {
  const isPinned = preference?.pinnedAt !== undefined

  async function save(edit: ItemEdit) {
    await editItem({ item: entry.identity, edit })
  }

  function runEdit(edit: ItemEdit) {
    void save(edit).catch((error) =>
      toastError(error, 'Could not update picker preferences')
    )
  }

  const actionClass =
    'hover:bg-m3-surface-container-highest data-popup-open:bg-m3-surface-container-highest'
  return (
    <div className='composer-picker-row-actions *:text-muted-foreground flex shrink-0 items-center gap-1 pr-1'>
      <CategoryPicker
        categories={categories}
        value={preference?.categoryId}
        onChange={(categoryId) => runEdit({ action: 'assign', categoryId })}
        onCreate={(name) => save({ action: 'createCategory', name })}
        onEdit={onEdit}
        trigger={
          <Popover.Trigger
            render={
              <RippleButton
                aria-label={`Change category for ${entry.label}`}
                className={actionClass}
                size='icon-sm'
                variant='stealth'
              >
                <FolderCogIcon />
              </RippleButton>
            }
          />
        }
      />
      <RippleButton
        aria-label={`${isPinned ? 'Unpin' : 'Pin'} ${entry.label}`}
        aria-pressed={isPinned}
        className={actionClass}
        onClick={() => runEdit({ action: 'pin', pinned: !isPinned })}
        size='icon-sm'
        variant='stealth'
      >
        <PinIcon className={isPinned ? 'fill-muted-foreground' : undefined} />
      </RippleButton>
    </div>
  )
}

function PickerChoice({ entry, selected, subtitle, pending, onSelect }: ChoiceProps) {
  const { identity, label, avatarId, unavailable } = entry
  return (
    <RippleButton
      data-picker-choice=''
      aria-current={selected || undefined}
      aria-label={unavailable ? `${label} (unavailable)` : label}
      aria-disabled={pending || undefined}
      className='h-auto min-h-10 min-w-0 flex-1 justify-start gap-2 rounded-lg px-2 py-2 text-left whitespace-normal'
      disabled={unavailable}
      size={null}
      variant='plain'
      onClick={pending ? undefined : onSelect}
    >
      {identity.kind === 'agent'
        ? <AgentItemLabel agent={{ id: identity.ref, name: label, avatarId }} />
        : (
          <>
            <PickerModelIcon id={identity.ref} label={label} />
            <span className='grid min-w-0 gap-0.5 wrap-anywhere'>
              <span>{label}</span>
              {subtitle && (
                <span className='text-muted-foreground text-xs'>{subtitle}</span>
              )}
            </span>
          </>
        )}
      {selected && <CheckIcon className='text-primary ml-auto shrink-0' />}
    </RippleButton>
  )
}
