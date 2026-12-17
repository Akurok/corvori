import { CategoryActions } from '@/components/chat/categories/category-actions'
import { CategoryEditor, type CategoryEditorState } from '@/components/chat/categories/category-editor'
import { CategoryPicker } from '@/components/chat/categories/category-picker'
import { PinIcon } from '@/components/ui/icons'
import { OverlayScrollArea } from '@/components/ui/overlay-scroll-area'
import { SearchInput } from '@/components/ui/search-input'
import { toastError } from '@/lib/notifications'
import { api } from '@cv/convex/_generated/api'
import type { CategoryEdit, ItemEdit, PickerItem, PickerOrganization } from '@cv/convex/validators/userCategories'
import { useMutation } from 'convex/react'
import { useCallback, useMemo, useRef, useState } from 'react'

import { type PickerEntry, type PickerGroup, pickerGroups } from './groups'
import type { PickerListState } from './list-position'
import { PickerRow } from './row'
import { useVirtualPickerList } from './virtual-list'

type CategoryMenuState = {
  id: number
  open: boolean
  entry: PickerEntry
  anchor: HTMLButtonElement
}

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
  const [categoryMenu, setCategoryMenu] = useState<CategoryMenuState>()
  const [trackedReset, setTrackedReset] = useState(state.resetVersion)
  if (trackedReset !== state.resetVersion) {
    setTrackedReset(state.resetVersion)
    if (editor) setEditor(undefined)
    if (categoryMenu) setCategoryMenu(undefined)
  }
  const searchRef = useRef<HTMLInputElement>(null)
  const suppressedAnchorRef = useRef<HTMLButtonElement | null>(null)
  const nextMenuIdRef = useRef(0)
  const edit = useMutation(api.settings.editUserCategory)
  const editItem = useMutation(api.settings.editUserCategoryItem)
  const categoriesLoading = loading || !organization
  const { query } = state
  const groups = useMemo(
    () => categoriesLoading ? [] : pickerGroups(entries, organization, grouping, query),
    [categoriesLoading, entries, grouping, organization, query],
  )
  const {
    listRef,
    measureRef,
    sections,
    topSpacer,
    bottomSpacer,
    search,
    handleScroll,
  } = useVirtualPickerList({
    groups,
    selected,
    pinnedRef: categoryMenu?.open ? categoryMenu.entry.identity.ref : undefined,
    state,
    visible,
    loading: categoriesLoading,
    selectionReady,
  })
  const noun = kind === 'agent' ? 'agents' : 'models'

  const saveCategory = useCallback(
    async (change: CategoryEdit) => {
      await edit({ kind, edit: change })
    },
    [edit, kind],
  )

  const saveItemEdit = useCallback(
    async (item: PickerItem, change: ItemEdit) => {
      await editItem({ item, edit: change })
    },
    [editItem],
  )

  const runItemEdit = useCallback(
    (item: PickerItem, change: ItemEdit) => {
      void saveItemEdit(item, change).catch((error) =>
        toastError(error, 'Could not update picker preferences')
      )
    },
    [saveItemEdit],
  )

  const handleTogglePin = useCallback(
    (entry: PickerEntry, pinned: boolean) => {
      runItemEdit(entry.identity, { action: 'pin', pinned })
    },
    [runItemEdit],
  )

  const handleOpenCategory = useCallback(
    (entry: PickerEntry, anchor: HTMLButtonElement) => {
      if (suppressedAnchorRef.current === anchor) {
        suppressedAnchorRef.current = null
        return
      }
      setCategoryMenu((current) => {
        if (current?.open && current.anchor === anchor) {
          return { ...current, open: false }
        }
        return { id: ++nextMenuIdRef.current, open: true, entry, anchor }
      })
    },
    [],
  )

  const handleCategoryOpenChange = useCallback(
    (nextOpen: boolean, details?: { reason?: string; event?: Event }) => {
      if (nextOpen) return
      setCategoryMenu((current) => {
        if (!current) return current
        const target = details?.event?.target
        if (
          details?.reason === 'outside-press'
          && target instanceof Node
          && current.anchor.contains(target)
        ) {
          suppressedAnchorRef.current = current.anchor
          const anchor = current.anchor
          const clear = () => {
            if (suppressedAnchorRef.current === anchor) {
              suppressedAnchorRef.current = null
            }
          }
          window.addEventListener('pointerup', () => window.setTimeout(clear, 0), {
            once: true,
            capture: true,
          })
          window.addEventListener('pointercancel', clear, {
            once: true,
            capture: true,
          })
        }
        return { ...current, open: false }
      })
    },
    [],
  )

  const activeCategoryPreference = useMemo(() => {
    if (!categoryMenu || !organization) return undefined
    const ref = categoryMenu.entry.identity.ref
    return organization.items.find((item) => item.ref === ref)
  }, [categoryMenu, organization])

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
        onScroll={handleScroll}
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
        {topSpacer > 0 && <div aria-hidden style={{ height: topSpacer }} />}
        {organization
          && sections.map((section) => (
            <section key={section.group.id} aria-label={section.group.label}>
              {section.header && (
                <div ref={measureRef} data-virtual-key={section.header.key}>
                  <PickerSectionHeader group={section.group} onEdit={setEditor} />
                </div>
              )}
              {section.rows.map((row) => (
                <div
                  key={row.entry.identity.ref}
                  ref={measureRef}
                  data-virtual-key={row.key}
                  className={row.isLastInGroup ? 'pb-1' : undefined}
                >
                  <PickerRow
                    entry={row.entry}
                    preference={row.preference}
                    selected={row.entry.identity.ref === selected}
                    subtitle={row.subtitle}
                    pending={pending}
                    categoryOpen={Boolean(categoryMenu?.open)
                      && categoryMenu?.entry.identity.ref === row.entry.identity.ref}
                    onSelect={onSelect}
                    onTogglePin={handleTogglePin}
                    onOpenCategory={handleOpenCategory}
                  />
                </div>
              ))}
            </section>
          ))}
        {bottomSpacer > 0 && <div aria-hidden style={{ height: bottomSpacer }} />}
      </OverlayScrollArea>
      {organization && categoryMenu && (
        <CategoryPicker
          key={categoryMenu.id}
          categories={organization.categories}
          value={activeCategoryPreference?.categoryId}
          open={categoryMenu.open}
          anchor={categoryMenu.anchor}
          finalFocus={() => categoryMenu.anchor.isConnected ? categoryMenu.anchor : true}
          onOpenChange={handleCategoryOpenChange}
          onOpenChangeComplete={(nextOpen) => {
            if (!nextOpen) {
              setCategoryMenu((current) =>
                current?.id === categoryMenu.id && !current.open
                  ? undefined
                  : current
              )
            }
          }}
          onChange={(categoryId) =>
            runItemEdit(categoryMenu.entry.identity, { action: 'assign', categoryId })}
          onCreate={(name) =>
            saveItemEdit(categoryMenu.entry.identity, {
              action: 'createCategory',
              name,
            })}
          onEdit={setEditor}
        />
      )}
    </>
  )
}

type PickerSectionHeaderProps = {
  group: PickerGroup
  onEdit: (editor: CategoryEditorState) => void
}

function PickerSectionHeader({ group, onEdit }: PickerSectionHeaderProps) {
  const { categoryId, label } = group
  return (
    <div className='text-muted-foreground flex min-h-7 items-center gap-2 pl-2 text-xs'>
      {group.pinned && <PinIcon className='size-3.5 shrink-0' />}
      <span className='min-w-0 flex-1 wrap-anywhere'>{label}</span>
      {categoryId && <CategoryActions id={categoryId} name={label} onEdit={onEdit} />}
    </div>
  )
}
