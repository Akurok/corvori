import { Combobox, Dialog, Label } from '@/components/ui'
import { api } from '@cv/convex/_generated/api'
import type { CategoryEdit, CategoryKind, ItemCategoryEdit } from '@cv/convex/validators/userCategories'
import { useMutation, useQuery } from 'convex/react'
import { useId, useRef, useState } from 'react'

import { CategoryEditor, type CategoryEditorState } from './category-editor'
import { CategoryPicker } from './category-picker'

const editorTitles = {
  rename: 'Rename category',
  remove: 'Delete category',
}

const DRAFT_CATEGORY_ID = 'draft-category'

type CategorySettingProps = {
  kind: CategoryKind
  itemRef?: string
  disabled?: boolean
  value?: ItemCategoryEdit | null
  onChange: (edit: ItemCategoryEdit | null) => void
}

export function CategorySetting({
  kind,
  itemRef,
  disabled,
  value,
  onChange,
}: CategorySettingProps) {
  const id = useId()
  const trigger = useRef<HTMLButtonElement>(null)
  const [editor, setEditor] = useState<CategoryEditorState>()
  const organization = useQuery(api.settings.getUserCategories, disabled ? 'skip' : {})
  const editCategory = useMutation(api.settings.editUserCategory)
  const bucket = organization?.[kind]
  const savedId = bucket?.items.find(({ ref }) => ref === itemRef)?.categoryId ?? null
  const draftCategory = value?.action === 'createCategory'
    ? { id: DRAFT_CATEGORY_ID, name: value.name, draft: true }
    : undefined
  const categories = bucket?.categories ?? []
  const matchingCategory = draftCategory
    && categories.find(({ name }) =>
      name.toLowerCase() === draftCategory.name.toLowerCase()
    )
  const options = draftCategory && !matchingCategory
    ? [...categories, draftCategory]
    : categories
  const draftId = matchingCategory?.id ?? draftCategory?.id
  const categoryId = value?.action === 'assign' ? value.categoryId : draftId ?? savedId
  const category = options.find(({ id }) => id === categoryId)

  function assign(categoryId: string | null) {
    onChange(categoryId === savedId ? null : { action: 'assign', categoryId })
  }

  async function save(edit: CategoryEdit) {
    await editCategory({ kind, edit })
  }

  async function create(name: string) {
    onChange({ action: 'createCategory', name })
  }

  return (
    <div className='flex min-w-0 flex-col items-start gap-1.5'>
      <Label className='text-foreground' htmlFor={id}>Category</Label>
      <CategoryPicker
        categories={options}
        value={categoryId ?? undefined}
        onChange={assign}
        onCreate={create}
        onEdit={setEditor}
        trigger={
          <Combobox.Trigger
            id={id}
            ref={trigger}
            aria-describedby={`${id}-value`}
            disabled={disabled || !bucket}
            className='w-auto max-w-full'
          >
            <Combobox.DisplayValue
              id={`${id}-value`}
              label={!bucket ? 'Loading…' : category?.name ?? 'Uncategorized'}
            />
          </Combobox.Trigger>
        }
      />
      <Dialog
        open={!!editor}
        onOpenChange={(open) => {
          if (!open) setEditor(undefined)
        }}
      >
        <Dialog.Content className='max-w-sm' finalFocus={trigger} showCloseButton={false}>
          {editor && (
            <>
              <Dialog.Title>{editorTitles[editor.action]}</Dialog.Title>
              <CategoryEditor
                state={editor}
                save={save}
                close={() => setEditor(undefined)}
              />
            </>
          )}
        </Dialog.Content>
      </Dialog>
    </div>
  )
}
