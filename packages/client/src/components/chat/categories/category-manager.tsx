import { Button } from '@/components/ui/button'
import { Popover } from '@/components/ui/popover'
import { RippleButton } from '@/components/ui/ripple-button'
import { SearchInput } from '@/components/ui/search-input'
import { Tooltip } from '@/components/ui/tooltip'
import { commandFilter } from '@/lib/command-filter'
import { toastError } from '@/lib/notifications'
import type { CategoryEdit, CategoryKind, PickerOrganization } from '@cv/convex/validators/userCategories'
import { FolderCogIcon, XIcon } from 'lucide-react'
import { useRef, useState } from 'react'

import { CategoryActions } from './category-actions'
import { CategoryCreateOption } from './category-create-option'
import { CategoryEditor, type CategoryEditorState } from './category-editor'

type CategoryManagerProps = {
  kind: CategoryKind
  organization?: PickerOrganization
  save: (edit: CategoryEdit) => Promise<void>
}

export function CategoryManager({ kind, organization, save }: CategoryManagerProps) {
  const [editor, setEditor] = useState<CategoryEditorState>()
  const [query, setQuery] = useState('')
  const [creating, setCreating] = useState(false)
  const closeRef = useRef<HTMLButtonElement>(null)
  const searchRef = useRef<HTMLInputElement>(null)
  const term = query.trim()
  const categories = organization?.categories ?? []
  const matches = term
    ? categories.filter(({ name }) => commandFilter(name, term) > 0)
    : categories
  const exactMatch = categories.some(({ name }) =>
    name.toLowerCase() === term.toLowerCase()
  )
  const canCreate = Boolean(organization && term && !exactMatch && !editor)

  function closeEditor() {
    setEditor(undefined)
    closeRef.current?.focus({ preventScroll: true })
  }

  async function createCategory() {
    if (!canCreate || creating) return
    setCreating(true)
    try {
      await save({ action: 'create', name: term })
    } catch (error) {
      toastError(error, 'Could not create the category')
    } finally {
      setCreating(false)
    }
  }

  return (
    <Popover
      onOpenChange={(open) => {
        if (open) return
        setEditor(undefined)
        setQuery('')
      }}
    >
      <Tooltip longPress>
        <Tooltip.Trigger
          render={
            <Popover.Trigger
              render={
                <RippleButton
                  aria-label='Manage categories'
                  disabled={!organization}
                  size='icon-sm'
                  variant='stealth'
                />
              }
            />
          }
        >
          <FolderCogIcon />
        </Tooltip.Trigger>
        <Tooltip.Content>Manage categories</Tooltip.Content>
      </Tooltip>
      <Popover.Content align='end' side='top' className='max-h-(--available-height) w-72'>
        <div className='flex shrink-0 items-center justify-between gap-2 pl-1'>
          <Popover.Title>Manage categories</Popover.Title>
          <Popover.Close
            aria-label='Close category manager'
            ref={closeRef}
            render={<Button size='icon-sm' variant='stealth' />}
          >
            <XIcon />
          </Popover.Close>
        </div>
        <SearchInput
          ref={searchRef}
          aria-label='Search or create categories'
          className='shrink-0'
          maxLength={64}
          placeholder='Search or create categories…'
          value={query}
          onValueChange={setQuery}
          onKeyDown={(event) => {
            if (
              event.key !== 'Enter' || event.nativeEvent.isComposing
              || event.keyCode === 229
            ) return
            event.preventDefault()
            if (!matches.length) void createCategory()
          }}
        />
        {editor && (
          <CategoryEditor
            key={`${editor.action}:${editor.id}`}
            state={editor}
            save={save}
            close={closeEditor}
          />
        )}
        {organization && matches.length > 0 && (
          <CategoryManagerList
            kind={kind}
            categories={matches}
            items={organization.items}
            onEdit={setEditor}
          />
        )}
        {canCreate && (
          <CategoryCreateOption
            name={term}
            pending={creating}
            onClick={(event) => {
              if (event.detail === 0) searchRef.current?.focus({ preventScroll: true })
              void createCategory()
            }}
          />
        )}
        {!term && !categories.length && (
          <p className='text-muted-foreground px-1'>
            Enter a name to create your first category.
          </p>
        )}
      </Popover.Content>
    </Popover>
  )
}

type CategoryManagerListProps = {
  kind: CategoryKind
  categories: PickerOrganization['categories']
  items: PickerOrganization['items']
  onEdit: (editor: CategoryEditorState) => void
}

function CategoryManagerList(
  { kind, categories, items, onEdit }: CategoryManagerListProps,
) {
  const counts = new Map<string, number>()
  for (const { categoryId } of items) {
    if (categoryId !== undefined) {
      counts.set(categoryId, (counts.get(categoryId) ?? 0) + 1)
    }
  }

  return (
    <ul
      className='max-h-45 min-h-0 overflow-y-auto overscroll-contain'
      aria-label='Saved categories'
    >
      {categories.map(({ id, name }) => {
        const count = counts.get(id) ?? 0
        return (
          <li key={id} className='flex min-h-9 items-center gap-2 rounded-sm pl-1'>
            <span className='min-w-0 flex-1 wrap-anywhere'>{name}</span>
            <span className='text-muted-foreground shrink-0 text-xs'>
              {count} {count === 1 ? kind : `${kind}s`}
            </span>
            <CategoryActions id={id} name={name} onEdit={onEdit} />
          </li>
        )
      })}
    </ul>
  )
}
