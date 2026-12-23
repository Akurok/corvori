import { CheckIcon, FolderCogIcon, PinIcon } from '@/components/ui/icons'
import { RippleButton } from '@/components/ui/ripple-button'
import { cn } from '@/lib/utils'
import type { PickerItemPreferences } from '@cv/convex/validators/userCategories'
import { memo } from 'react'

import { AgentItemLabel } from '../agent-combobox'
import type { PickerEntry } from './groups'
import { PickerModelIcon } from './model-icon'

type ChoiceProps = {
  entry: PickerEntry
  selected: boolean
  subtitle?: string
  pending: boolean
  onSelect: (entry: PickerEntry) => void
}

type RowActionsProps = {
  entry: PickerEntry
  isPinned: boolean
  categoryOpen: boolean
  onTogglePin: (entry: PickerEntry, pinned: boolean) => void
  onOpenCategory: (entry: PickerEntry, anchor: HTMLButtonElement) => void
}

type PickerRowProps = ChoiceProps & {
  preference?: PickerItemPreferences
  categoryOpen: boolean
  onTogglePin: (entry: PickerEntry, pinned: boolean) => void
  onOpenCategory: (entry: PickerEntry, anchor: HTMLButtonElement) => void
}

export const PickerRow = memo(function PickerRow({
  preference,
  categoryOpen,
  onTogglePin,
  onOpenCategory,
  ...choice
}: PickerRowProps) {
  const isPinned = preference?.pinnedAt !== undefined
  return (
    <div
      data-menu-open={categoryOpen ? '' : undefined}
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
        isPinned={isPinned}
        categoryOpen={categoryOpen}
        onTogglePin={onTogglePin}
        onOpenCategory={onOpenCategory}
      />
    </div>
  )
})

function RowActions({
  entry,
  isPinned,
  categoryOpen,
  onTogglePin,
  onOpenCategory,
}: RowActionsProps) {
  const actionClass =
    'hover:bg-m3-surface-container-highest data-popup-open:bg-m3-surface-container-highest'
  return (
    <div className='composer-picker-row-actions *:text-muted-foreground flex shrink-0 items-center gap-1 pr-1'>
      <RippleButton
        aria-label={`Change category for ${entry.label}`}
        aria-haspopup='dialog'
        aria-expanded={categoryOpen}
        data-popup-open={categoryOpen ? '' : undefined}
        className={actionClass}
        onClick={(event) => onOpenCategory(entry, event.currentTarget)}
        size='icon-sm'
        variant='stealth'
      >
        <FolderCogIcon />
      </RippleButton>
      <RippleButton
        aria-label={`${isPinned ? 'Unpin' : 'Pin'} ${entry.label}`}
        aria-pressed={isPinned}
        className={actionClass}
        onClick={() => onTogglePin(entry, !isPinned)}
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
      onClick={pending ? undefined : () => onSelect(entry)}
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
