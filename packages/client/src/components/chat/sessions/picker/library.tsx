import { CategoryActions } from '@/components/chat/categories/category-actions'
import { CategoryEditor, type CategoryEditorState } from '@/components/chat/categories/category-editor'
import { CategoryPicker } from '@/components/chat/categories/category-picker'
import { Popover } from '@/components/ui/popover'
import { RippleButton } from '@/components/ui/ripple-button'
import { SearchInput } from '@/components/ui/search-input'
import { toastError } from '@/lib/notifications'
import { cn } from '@/lib/utils'
import { api } from '@cv/convex/_generated/api'
import type { CategoryEdit, ItemEdit, PickerOrganization } from '@cv/convex/validators/userCategories'
import { useMutation } from 'convex/react'
import { BotIcon, CheckIcon, CpuIcon, FolderCogIcon, PinIcon } from '@/components/ui/icons'
import { useRef, useState } from 'react'

import { AgentItemLabel } from '../agent-combobox'
import { type PickerEntry, type PickerGroup, pickerGroups } from './groups'

type LibraryProps = {
  kind: 'agent' | 'model'
  entries: PickerEntry[]
  organization?: PickerOrganization
  grouping?: 'custom' | 'provider'
  selected?: string
  pending?: boolean
  loading?: boolean
  controls?: React.ReactNode
  onSelect: (entry: PickerEntry) => void
}

export function PickerLibrary({
  kind,
  entries,
  organization,
  grouping = 'custom',
  selected,
  pending,
  loading,
  controls,
  onSelect,
}: LibraryProps) {
  const [query, setQuery] = useState('')
  const [editor, setEditor] = useState<CategoryEditorState>()
  const listRef = useRef<HTMLDivElement>(null)
  const searchRef = useRef<HTMLInputElement>(null)
  const edit = useMutation(api.settings.editUserCategory)
  const editItem = useMutation(api.settings.editUserCategoryItem)
  const noun = kind === 'agent' ? 'agents' : 'models'
  const groups = pickerGroups(entries, organization, grouping, query)
  const categories = organization?.categories ?? []

  function runItemEdit(entry: PickerEntry, update: ItemEdit) {
    void editItem({ item: entry.identity, edit: update }).catch((error) =>
      toastError(error, 'Could not update picker preferences')
    )
  }

  async function saveCategory(change: CategoryEdit) {
    await edit({ kind, edit: change })
  }

  function closeEditor() {
    setEditor(undefined)
    searchRef.current?.focus({ preventScroll: true })
  }

  return (
    <>
      <SearchInput
        ref={searchRef}
        aria-label={`Search ${noun}`}
        placeholder={`Search ${noun}…`}
        className='h-10'
        inputClassName='h-10'
        value={query}
        onValueChange={(value) => {
          setQuery(value)
          if (listRef.current) listRef.current.scrollTop = 0
        }}
        onKeyDown={(event) => {
          if (event.key !== 'ArrowDown' && event.key !== 'Enter') return
          const first = listRef.current?.querySelector<HTMLButtonElement>(
            '[data-picker-choice]:not(:disabled)',
          )
          if (!first) return
          event.preventDefault()
          if (event.key === 'Enter') first.click()
          else first.focus()
        }}
      />
      <div className='flex shrink-0'>
        {controls}
      </div>
      {editor && (
        <CategoryEditor
          key={`${editor.action}:${editor.id}`}
          className='bg-m3-surface-container-low rounded-xl p-2'
          state={editor}
          save={saveCategory}
          close={closeEditor}
        />
      )}
      <div
        ref={listRef}
        role='group'
        aria-label={kind === 'agent' ? 'Agent results' : 'Model results'}
        className='min-h-0 flex-1 overflow-y-auto overscroll-contain'
      >
        {loading && (
          <p role='status' className='text-muted-foreground p-2'>Loading {noun}…</p>
        )}
        {!loading && groups.length === 0 && (
          <p role='status' className='text-muted-foreground p-2'>No {noun} found.</p>
        )}
        {groups.map((group) => (
          <PickerSection
            key={group.id}
            group={group}
            onEdit={setEditor}
            renderEntry={({ entry, preference }) => {
              const isSelected = entry.identity.ref === selected
              const isPinned = preference?.pinnedAt !== undefined
              return (
                <div
                  key={entry.identity.ref}
                  className={cn(
                    'hover:bg-m3-surface-container-high focus-within:bg-m3-surface-container-high flex rounded-lg transition-colors',
                    isSelected && 'bg-m3-surface-container',
                  )}
                >
                  <PickerChoice
                    entry={entry}
                    selected={isSelected}
                    showProvider={grouping !== 'provider' || isPinned}
                    disabled={pending || entry.unavailable}
                    onSelect={() => onSelect(entry)}
                  />
                  <div className='*:text-muted-foreground flex shrink-0 items-center gap-1 pr-1'>
                    <CategoryPicker
                      categories={categories}
                      value={preference?.categoryId}
                      onChange={(categoryId) =>
                        runItemEdit(entry, { action: 'assign', categoryId })}
                      onCreate={async (name) => {
                        await editItem({
                          item: entry.identity,
                          edit: { action: 'createCategory', name },
                        })
                      }}
                      onEdit={setEditor}
                      trigger={
                        <Popover.Trigger
                          render={
                            <RippleButton
                              aria-label={`Change category for ${entry.label}`}
                              className='hover:bg-m3-surface-container-highest data-popup-open:bg-m3-surface-container-highest'
                              disabled={!organization}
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
                      className='hover:bg-m3-surface-container-highest'
                      disabled={!organization}
                      onClick={() =>
                        runItemEdit(entry, { action: 'pin', pinned: !isPinned })}
                      size='icon-sm'
                      variant='stealth'
                    >
                      <PinIcon
                        className={isPinned ? 'fill-muted-foreground' : undefined}
                      />
                    </RippleButton>
                  </div>
                </div>
              )
            }}
          />
        ))}
      </div>
    </>
  )
}

type PickerSectionProps = {
  group: PickerGroup
  onEdit: (editor: CategoryEditorState) => void
  renderEntry: (entry: PickerGroup['entries'][number]) => React.ReactNode
}

function PickerSection({ group, onEdit, renderEntry }: PickerSectionProps) {
  const { categoryId, label } = group
  return (
    <section aria-label={label} className='pb-1'>
      <div className='text-muted-foreground flex min-h-7 items-center gap-2 pl-2 text-xs'>
        {group.pinned && <PinIcon className='size-3.5 shrink-0' />}
        <span className='min-w-0 flex-1 wrap-anywhere'>{label}</span>
        {categoryId && <CategoryActions id={categoryId} name={label} onEdit={onEdit} />}
      </div>
      {group.entries.map(renderEntry)}
    </section>
  )
}

type PickerChoiceProps = {
  entry: PickerEntry
  selected: boolean
  showProvider: boolean
  disabled?: boolean
  onSelect: () => void
}

function PickerChoice(
  { entry, selected, showProvider, disabled, onSelect }: PickerChoiceProps,
) {
  const agent = entry.identity.kind === 'agent'
    ? { id: entry.identity.ref, name: entry.label, avatarId: entry.avatarId }
    : undefined
  return (
    <RippleButton
      data-picker-choice=''
      aria-current={selected || undefined}
      aria-label={entry.unavailable ? `${entry.label} (unavailable)` : entry.label}
      className='h-auto min-h-10 min-w-0 flex-1 justify-start gap-2 rounded-lg px-2 py-2 text-left whitespace-normal'
      disabled={disabled}
      size={null}
      variant='plain'
      onClick={onSelect}
    >
      {agent
        ? <AgentItemLabel agent={agent} />
        : (
          <>
            {entry.provider ? <CpuIcon /> : <BotIcon />}
            <span className='grid min-w-0 gap-0.5 wrap-anywhere'>
              <span>{entry.label}</span>
              {showProvider && entry.provider && (
                <span className='text-muted-foreground text-xs'>
                  {entry.provider.label}
                </span>
              )}
            </span>
          </>
        )}
      {selected && <CheckIcon className='ml-auto' />}
    </RippleButton>
  )
}
