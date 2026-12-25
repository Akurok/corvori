import { AnimatedToolbar } from '@/components/ui/animated-toolbar'
import { ArchiveIcon, BookOpenIcon, ChevronsDownUpIcon, ChevronsUpDownIcon, CircleHelpIcon, FolderInputIcon, SquarePenIcon, UserIcon } from '@/components/ui/icons'
import { OverlayScrollArea } from '@/components/ui/overlay-scroll-area'
import { Popover } from '@/components/ui/popover'
import { QuickTooltip } from '@/components/ui/quick-tooltip'
import { RippleButton } from '@/components/ui/ripple-button'
import { SearchInput } from '@/components/ui/search-input'
import { Surface } from '@/components/ui/surface'
import { toastError } from '@/lib/notifications'
import { cn } from '@/lib/utils'
import { api } from '@cv/convex/_generated/api'
import type { Move } from '@cv/convex/validators/documents'
import { DndContext, DragOverlay, PointerSensor, pointerWithin, useDroppable, useSensor, useSensors } from '@dnd-kit/core'
import { useMutation } from 'convex/react'
import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import { PageIcon, useCreatePage } from './page-basics'
import { PageBranch } from './page-branch'
import { type DropTarget, matchingPaths, pageDrop, pageTree } from './page-tree-model'
import { type Page, type PageId, pagePath, type View } from './types'

type TreeProps = {
  pages: Page[]
  current?: Page
  view: View
  change: (value: View) => void
  close: () => void
}

const views = [
  ['All documents', BookOpenIcon],
  ['Shared with me', UserIcon],
  ['Archive', ArchiveIcon],
] as const

const activation = { activationConstraint: { distance: 7 } }

export function PageTree({ pages, current, view, change, close }: TreeProps) {
  const tree = useMemo(() => pageTree(pages), [pages])
  const [query, search] = useState('')
  const visible = useMemo(() => matchingPaths(tree, query), [tree, query])
  const [folded, fold] = useState(new Set<PageId>())
  const [drag, setDrag] = useState<Page>()
  const [target, setTarget] = useState<DropTarget>()
  const viewport = useRef<HTMLDivElement>(null)
  const [keyboardMove, setKeyboardMove] = useState<Move>()
  const sensors = useSensors(useSensor(PointerSensor, activation))
  const create = useCreatePage()
  const move = useMutation(api.documents.move)
  const parents = [...tree.groups.keys()].filter(id => id !== undefined)

  useLayoutEffect(() => {
    if (!keyboardMove) return
    // Reparenting remounts the link, so return focus after the new branch opens.
    const selector = 'a[href="' + pagePath(keyboardMove.documentId) + '"]'
    viewport.current?.querySelector<HTMLAnchorElement>(selector)?.focus()
  }, [keyboardMove])

  function toggle(id: PageId, expand = false) {
    fold(previous => {
      const next = new Set(previous)
      if (expand || next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  function add(parent?: PageId) {
    if (parent) toggle(parent, true)
    search('')
    void create(parent)
  }

  async function place(id: PageId, drop: DropTarget, keyboard = false) {
    const intent = pageDrop(tree, id, drop)
    if (!intent) return
    try {
      await move(intent)
      if (intent.parentId) toggle(intent.parentId, true)
      if (keyboard) setKeyboardMove(intent)
    } catch (error) {
      toastError(error, 'Could not move page')
    }
  }

  function reset() {
    setDrag(undefined)
    setTarget(undefined)
  }

  return (
    <DndContext
      sensors={sensors}
      collisionDetection={args => {
        const point = args.pointerCoordinates
        const rect = viewport.current?.getBoundingClientRect()
        const hits = pointerWithin(args)
        // Rows scrolled underneath the heading cannot receive drops.
        if (point && rect && (point.y < rect.top || point.y > rect.bottom)) {
          return hits.filter(hit => hit.id === 'page-root')
        }
        return hits
      }}
      onDragStart={({ active }) => setDrag(tree.byId.get(active.id as PageId))}
      onDragOver={({ over }) => setTarget(over?.data.current as DropTarget | undefined)}
      onDragCancel={reset}
      onDragEnd={({ active, over }) => {
        reset()
        if (over?.data.current) {
          void place(active.id as PageId, over.data.current as DropTarget)
        }
      }}
    >
      <Surface className='flex h-full min-h-0 flex-col gap-2 rounded-none border-0 px-0 pt-3'>
        <header className='flex flex-col gap-2 px-3'>
          <LibraryLinks
            selected={current ? undefined : view}
            change={change}
            create={() => add()}
          />
          <PageHeading
            dragging={!!drag}
            canFold={!visible && !!parents.length}
            expanded={parents.some(id => !folded.has(id))}
            toggle={collapse => fold(new Set(collapse ? parents : []))}
          />
          <PageSearch query={query} search={search} />
        </header>
        <OverlayScrollArea
          ref={viewport}
          className='flex-1 overscroll-contain [overflow-anchor:none]'
          contentClassName='px-2 pt-1 pb-4'
        >
          {visible?.size === 0 || !tree.byId.size
            ? (
              <p role='status' className='text-muted-foreground px-3 py-2 text-sm'>
                {visible ? 'No matching pages' : 'No pages yet'}
              </p>
            )
            : (
              <PageBranch
                tree={tree}
                current={current}
                folded={folded}
                visible={visible}
                toggle={toggle}
                close={close}
                add={add}
                drag={drag}
                target={target}
                place={place}
              />
            )}
        </OverlayScrollArea>
      </Surface>
      <DragOverlay dropAnimation={null}>
        {drag && (
          <div className='bg-popover flex items-center gap-2 rounded-md border px-3 py-2 text-sm font-medium shadow-lg'>
            <PageIcon page={drag} parent={tree.groups.has(drag._id)} />
            <span className='truncate'>{drag.label || drag.title}</span>
          </div>
        )}
      </DragOverlay>
    </DndContext>
  )
}

type LinksProps = Pick<TreeProps, 'change'> & { selected?: View; create: () => void }

function LibraryLinks({ selected, change, create }: LinksProps) {
  return (
    <>
      <RippleButton
        variant='outline'
        size='sm'
        className='focus-visible:border-ring h-11 w-full font-bold focus-visible:ring-0'
        onClick={create}
      >
        <SquarePenIcon /> New page
      </RippleButton>
      <nav aria-label='Document library' className='flex flex-col gap-0.5'>
        {views.map(([name, Icon]) => (
          <RippleButton
            key={name}
            variant='stealth'
            aria-current={name === selected ? 'page' : undefined}
            className='aria-[current=page]:bg-m3-surface-container-high h-9 justify-start rounded-md px-2'
            onClick={() => change(name)}
          >
            <Icon /> {name}
          </RippleButton>
        ))}
      </nav>
    </>
  )
}

function PageSearch(
  { query, search }: { query: string; search: (value: string) => void },
) {
  return (
    <div className='flex items-center gap-1'>
      <SearchInput
        placeholder='Search…'
        aria-label='Search pages'
        clearLabel='Clear page search'
        className='border-input/50 h-10 min-w-0 flex-1'
        value={query}
        onValueChange={search}
        onKeyDown={event => {
          if (event.key !== 'Escape' || !query) return
          event.preventDefault()
          event.stopPropagation()
          search('')
        }}
      />
      <PageHelp />
    </div>
  )
}

type HeadingProps = {
  dragging: boolean
  canFold: boolean
  expanded: boolean
  toggle: (collapse: boolean) => void
}

function PageHeading({ dragging, canFold, expanded, toggle }: HeadingProps) {
  const { setNodeRef, isOver } = useDroppable({ id: 'page-root', data: { root: true } })
  const label = expanded ? 'Collapse all pages' : 'Expand all pages'
  const Icon = expanded ? ChevronsDownUpIcon : ChevronsUpDownIcon
  return (
    <div
      ref={setNodeRef}
      data-page-drop={isOver ? 'root' : undefined}
      className={cn(
        'flex h-9 items-center justify-between rounded-md pl-2 transition-colors',
        dragging && 'bg-primary/10 text-primary',
        isOver && 'bg-primary/20 ring-primary ring-1 ring-inset',
      )}
    >
      {dragging
        ? (
          <span className='flex items-center gap-2 text-sm'>
            <FolderInputIcon /> Move to top level
          </span>
        )
        : (
          <>
            <h2 className='font-bold'>Pages</h2>
            <AnimatedToolbar>
              <AnimatedToolbar.Item visible={canFold}>
                <QuickTooltip text={label}>
                  <RippleButton
                    variant='stealth'
                    size='icon'
                    className='focus-visible:ring-inset'
                    aria-label={label}
                    onClick={() => toggle(expanded)}
                  >
                    <Icon />
                  </RippleButton>
                </QuickTooltip>
              </AnimatedToolbar.Item>
            </AnimatedToolbar>
          </>
        )}
    </div>
  )
}

function PageHelp() {
  return (
    <Popover>
      <Popover.Trigger
        render={
          <RippleButton
            size='icon'
            variant='stealth'
            className='text-muted-foreground'
            aria-label='Page search and move help'
          >
            <CircleHelpIcon />
          </RippleButton>
        }
      />
      <Popover.Content align='end' className='w-72 gap-3 p-4 text-sm'>
        <Popover.Title className='font-semibold'>Find and organize pages</Popover.Title>
        <p>Search titles, short titles and page previews, including collapsed pages.</p>
        <p>
          Drag the title or grip of a page you own. Drop at an edge to reorder, or in the
          center to nest. Drop on the Pages heading to move it to the top level.
        </p>
        <p>
          With a page focused, use Alt + ↑ or ↓ to reorder and Alt + ← or → to change its
          level.
        </p>
      </Popover.Content>
    </Popover>
  )
}
