import { Combobox } from '@/components/ui/combobox'
import { toastError } from '@/lib/notifications'
import { cn } from '@/lib/utils'
import type { PickerOrganization } from '@cv/convex/validators/userCategories'
import { useRef, useState } from 'react'

import { CategoryActions } from './category-actions'
import { CategoryCreateOption } from './category-create-option'
import type { CategoryEditorState } from './category-editor'

const UNCATEGORIZED = 'uncategorized'
const SEARCH_THRESHOLD = 3

type CategoryPickerProps = {
  categories: (PickerOrganization['categories'][number] & { draft?: boolean })[]
  value?: string
  onChange: (categoryId: string | null) => void
  onCreate?: (name: string) => Promise<void>
  onEdit: (state: CategoryEditorState) => void
  trigger: React.ReactNode
}

type CategorySnapshot = Pick<CategoryPickerProps, 'categories' | 'value'>

export function CategoryPicker({
  categories,
  value,
  onChange,
  onCreate,
  onEdit,
  trigger,
}: CategoryPickerProps) {
  const search = useRef<HTMLInputElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const create = useRef<HTMLButtonElement>(null)
  const empty = useRef<HTMLDivElement>(null)
  const openVersion = useRef(0)
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [creating, setCreating] = useState(false)
  const [snapshot, setSnapshot] = useState<CategorySnapshot>()
  const visibleCategories = snapshot?.categories ?? categories
  const term = query.trim()
  const nameKey = term.toLowerCase()
  const exactMatch = nameKey === UNCATEGORIZED
    || visibleCategories.some(({ name }) => name.toLowerCase() === nameKey)
  const canCreate = Boolean(onCreate && term && !exactMatch)
  const showSearch = !!onCreate || visibleCategories.length >= SEARCH_THRESHOLD
  const searchLabel = onCreate ? 'Search or create categories' : 'Search categories'

  function changeOpen(next: boolean) {
    setOpen(next)
    if (next) {
      setQuery('')
      setSnapshot(undefined)
    } else openVersion.current++
  }

  function select(next: string) {
    const categoryId = next && next !== UNCATEGORIZED ? next : null
    if (categoryId !== (value ?? null)) onChange(categoryId)
  }

  function edit(state: CategoryEditorState) {
    changeOpen(false)
    onEdit(state)
  }

  async function createCategory() {
    if (!onCreate || !canCreate || creating) return
    const version = openVersion.current
    // Keep the current results through creation and the closing transition.
    setSnapshot({ categories, value })
    setCreating(true)
    try {
      await onCreate(term)
      if (version === openVersion.current) changeOpen(false)
    } catch (error) {
      if (version === openVersion.current) setSnapshot(undefined)
      toastError(error, 'Could not create the category')
    } finally {
      setCreating(false)
    }
  }

  return (
    <Combobox
      value={(snapshot ? snapshot.value : value) ?? UNCATEGORIZED}
      onValueChange={select}
      open={open}
      onOpenChange={changeOpen}
    >
      {trigger}
      <Combobox.Content
        className={cn(
          'max-h-(--available-height) gap-0 *:data-[slot=command]:min-h-0',
          onCreate ? 'min-w-[min(17rem,calc(100dvw-2rem))]' : 'min-w-52',
        )}
        label={searchLabel}
        initialFocus={(type) => {
          const target = type === 'touch' ? list.current : search.current ?? list.current
          if (!target) return true
          // Keep the trigger in view when focusing the portaled picker.
          target.focus({ preventScroll: true })
          return false
        }}
      >
        {showSearch && (
          <Combobox.Search
            ref={search}
            maxLength={onCreate ? 64 : undefined}
            placeholder={`${searchLabel}…`}
            readOnly={!!snapshot}
            value={query}
            onValueChange={setQuery}
            onKeyDown={(event) => {
              if (event.key !== 'Enter') return
              if (event.nativeEvent.isComposing || event.keyCode === 229) return
              if (snapshot) {
                event.preventDefault()
                return
              }
              if (!create.current || !empty.current) return
              event.preventDefault()
              create.current.click()
            }}
          />
        )}
        <Combobox.List
          ref={list}
          label='Categories'
          className='max-h-52 min-h-0'
          inert={!!snapshot}
        >
          <Combobox.Empty ref={empty} className={canCreate ? 'hidden' : undefined}>
            No categories found.
          </Combobox.Empty>
          {/* cmdk sorts wrapped items as rows inside a group. */}
          <Combobox.Group className='p-0'>
            <Combobox.Item value={UNCATEGORIZED}>Uncategorized</Combobox.Item>
            {visibleCategories.map(({ id, name, draft }) => (
              <div
                key={id}
                className='group/category-row relative hidden has-data-[slot=command-item]:block'
              >
                <Combobox.Item
                  value={id}
                  searchText={name}
                  className='group-hover/category-row:bg-m3-surface-container-high group-focus-within/category-row:bg-m3-surface-container-high pr-10'
                >
                  {name}
                </Combobox.Item>
                {!draft && (
                  <div
                    className='absolute inset-y-0 right-1 flex items-center'
                    onKeyDown={(event) => {
                      // Keep menu keystrokes from selecting a cmdk option.
                      if (event.key !== 'Escape' && event.key !== 'Tab') {
                        event.stopPropagation()
                      }
                    }}
                  >
                    <CategoryActions
                      id={id}
                      name={name}
                      triggerClassName='hover:bg-m3-surface-container-highest data-popup-open:bg-m3-surface-container-highest'
                      onEdit={edit}
                    />
                  </div>
                )}
              </div>
            ))}
          </Combobox.Group>
        </Combobox.List>
        {canCreate && (
          <CategoryCreateOption
            ref={create}
            name={term}
            pending={creating || !!snapshot}
            onClick={() => void createCategory()}
          />
        )}
      </Combobox.Content>
    </Combobox>
  )
}
