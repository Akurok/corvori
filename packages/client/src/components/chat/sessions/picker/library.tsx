import { CategoryActions } from '@/components/chat/categories/category-actions'
import { CategoryEditor, type CategoryEditorState } from '@/components/chat/categories/category-editor'
import { PinIcon } from '@/components/ui/icons'
import { OverlayScrollArea } from '@/components/ui/overlay-scroll-area'
import { SearchInput } from '@/components/ui/search-input'
import { api } from '@cv/convex/_generated/api'
import type { CategoryEdit, PickerOrganization } from '@cv/convex/validators/userCategories'
import { useMutation } from 'convex/react'
import { useMemo, useRef, useState } from 'react'

import { type PickerEntry, type PickerGroup, pickerGroups } from './groups'
import { type PickerListState, usePickerListPosition } from './list-position'
import { PickerRow } from './row'

type LibraryProps = {
  kind: 'agent' | 'model'
  entries: PickerEntry[]
  organization?: PickerOrganization
  grouping?: 'custom' | 'provider'
  selected?: string
  pending?: boolean
  loading?: boolean
  selectionReady?: boolean
  visible: boolean
  state: PickerListState
  controls?: React.ReactNode
  onSelect: (entry: PickerEntry) => void
}

export function PickerLibrary({
  kind,
  entries,
  organization,
  grouping = 'custom',
  selected,
  pending = false,
  loading = false,
  selectionReady = true,
  visible,
  state,
  controls,
  onSelect,
}: LibraryProps) {
  const [editor, setEditor] = useState<CategoryEditorState>()
  const searchRef = useRef<HTMLInputElement>(null)
  const edit = useMutation(api.settings.editUserCategory)
  const editItem = useMutation(api.settings.editUserCategoryItem)
  const categoriesLoading = loading || !organization
  const { listRef, search, saveScroll } = usePickerListPosition({
    state,
    visible,
    loading: categoriesLoading,
    selectionReady,
  })
  const { query } = state
  const groups = useMemo(
    () => categoriesLoading ? [] : pickerGroups(entries, organization, grouping, query),
    [categoriesLoading, entries, grouping, organization, query],
  )
  const noun = kind === 'agent' ? 'agents' : 'models'

  async function saveCategory(change: CategoryEdit) {
    await edit({ kind, edit: change })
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
        onValueChange={search}
        onKeyDown={(event) => {
          if (event.key !== 'ArrowDown' && event.key !== 'Enter') return
          if (event.nativeEvent.isComposing) return
          const first = listRef.current?.querySelector<HTMLButtonElement>(
            '[data-picker-choice]:not(:disabled, [aria-disabled="true"])',
          )
          if (!first) return
          event.preventDefault()
          if (event.key === 'Enter') first.click()
          else first.focus()
        }}
      />
      <div className='flex shrink-0'>{controls}</div>
      {editor && (
        <CategoryEditor
          key={`${editor.action}:${editor.id}`}
          className='bg-m3-surface-container-low rounded-xl p-2'
          state={editor}
          save={saveCategory}
          close={() => {
            setEditor(undefined)
            searchRef.current?.focus({ preventScroll: true })
          }}
        />
      )}
      <OverlayScrollArea
        ref={listRef}
        onScroll={saveScroll}
        role='group'
        aria-label={kind === 'agent' ? 'Agent results' : 'Model results'}
        className='relative flex-1 overscroll-contain'
        contentClassName='pr-3'
      >
        {categoriesLoading && (
          <p role='status' className='text-muted-foreground p-2'>Loading {noun}…</p>
        )}
        {!categoriesLoading && groups.length === 0 && (
          <p role='status' className='text-muted-foreground p-2'>No {noun} found.</p>
        )}
        {organization
          && groups.map((group) => (
            <PickerSection key={group.id} group={group} onEdit={setEditor}>
              {group.entries.map(({ entry, preference, subtitle }) => (
                <PickerRow
                  key={entry.identity.ref}
                  entry={entry}
                  preference={preference}
                  categories={organization.categories}
                  selected={entry.identity.ref === selected}
                  subtitle={subtitle}
                  pending={pending}
                  onEdit={setEditor}
                  editItem={editItem}
                  onSelect={() => onSelect(entry)}
                />
              ))}
            </PickerSection>
          ))}
      </OverlayScrollArea>
    </>
  )
}

type PickerSectionProps = {
  group: PickerGroup
  onEdit: (editor: CategoryEditorState) => void
  children: React.ReactNode
}

function PickerSection({ group, onEdit, children }: PickerSectionProps) {
  const { categoryId, label } = group
  return (
    <section aria-label={label} className='pb-1'>
      <div className='text-muted-foreground flex min-h-7 items-center gap-2 pl-2 text-xs'>
        {group.pinned && <PinIcon className='size-3.5 shrink-0' />}
        <span className='min-w-0 flex-1 wrap-anywhere'>{label}</span>
        {categoryId && <CategoryActions id={categoryId} name={label} onEdit={onEdit} />}
      </div>
      {children}
    </section>
  )
}
