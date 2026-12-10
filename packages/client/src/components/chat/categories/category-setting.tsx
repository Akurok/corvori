import { Combobox, Dialog, Label } from '@/components/ui'
import { toastError } from '@/lib/notifications'
import { api } from '@cv/convex/_generated/api'
import type { CategoryEdit, PickerItem } from '@cv/convex/validators/userCategories'
import { useMutation, useQuery } from 'convex/react'
import { useId, useRef, useState } from 'react'

import { CategoryEditor, type CategoryEditorState } from './category-editor'
import { CategoryPicker } from './category-picker'

const editorTitles = {
  rename: 'Rename category',
  remove: 'Delete category',
}

export function CategorySetting({ item }: { item?: PickerItem }) {
  const id = useId()
  const trigger = useRef<HTMLButtonElement>(null)
  const [editor, setEditor] = useState<CategoryEditorState>()
  const organization = useQuery(api.settings.getUserCategories, item ? {} : 'skip')
  const editItem = useMutation(api.settings.editUserCategoryItem)
  const editCategory = useMutation(api.settings.editUserCategory)
  const bucket = item && organization?.[item.kind]
  const categoryId = bucket?.items.find(({ ref }) => ref === item?.ref)?.categoryId
  const category = bucket?.categories.find(({ id }) => id === categoryId)

  function assign(categoryId: string | null) {
    if (!item) return
    void editItem({ item, edit: { action: 'assign', categoryId } }).catch((error) =>
      toastError(error, 'Could not change the category')
    )
  }

  async function save(edit: CategoryEdit) {
    if (!item) return
    await editCategory({ kind: item.kind, edit })
  }

  async function create(name: string) {
    if (!item) return
    await editItem({ item, edit: { action: 'createCategory', name } })
  }

  return (
    <div className='flex min-w-0 flex-col items-start gap-1.5'>
      <Label className='text-foreground' htmlFor={id}>Category</Label>
      <CategoryPicker
        categories={bucket?.categories ?? []}
        value={category?.id}
        onChange={assign}
        onCreate={create}
        onEdit={setEditor}
        trigger={
          <Combobox.Trigger
            id={id}
            ref={trigger}
            aria-describedby={`${id}-value`}
            disabled={!bucket}
            className='w-auto max-w-full'
          >
            <Combobox.DisplayValue
              id={`${id}-value`}
              label={item && !bucket ? 'Loading…' : category?.name ?? 'Uncategorized'}
            />
          </Combobox.Trigger>
        }
      />
      {!item && (
        <p className='text-muted-foreground text-xs'>Save before choosing a category.</p>
      )}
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
