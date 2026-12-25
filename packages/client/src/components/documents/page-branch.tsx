import { Accordion } from '@/components/ui/accordion'
import { GripVerticalIcon, PlusIcon } from '@/components/ui/icons'
import { QuickTooltip } from '@/components/ui/quick-tooltip'
import { RippleButton } from '@/components/ui/ripple-button'
import { TreeDropTargets } from '@/components/ui/tree-drop-targets'
import { cn, formatRelativeTime } from '@/lib/utils'
import { useDraggable } from '@dnd-kit/core'
import type { KeyboardEvent } from 'react'
import { Link } from 'wouter'
import { PageStatusDot } from './activity'
import { PageIcon } from './page-basics'
import { PageMenu } from './page-menu'
import { type DropTarget, keyboardTarget, type PageTreeModel } from './page-tree-model'
import { type Page, type PageId, pagePath } from './types'

type BranchProps = {
  tree: PageTreeModel
  parent?: PageId
  depth?: number
  current?: Page
  folded: Set<PageId>
  visible?: Set<PageId>
  toggle: (id: PageId) => void
  close: () => void
  add: (id: PageId) => void
  drag?: Page
  target?: DropTarget
  place: (id: PageId, drop: DropTarget, keyboard?: boolean) => void
}

export function PageBranch(props: BranchProps) {
  const { tree, parent, visible } = props
  return tree.groups.get(parent)?.map(page => {
    if (visible && !visible.has(page._id)) return null
    return <Branch key={page._id} {...props} page={page} />
  })
}

type RowProps = BranchProps & { page: Page }

function Branch(props: RowProps) {
  const { page, tree, visible, folded, target, drag, depth = 0 } = props
  const children = tree.groups.get(page._id)
  const expanded = !!children && (!!visible || !folded.has(page._id))
  const ownBranch = drag?._id === page._id
  const placement = target && 'pageId' in target && target.pageId === page._id
    ? target.placement
    : undefined
  return (
    <div
      data-page-drop={placement}
      className={cn(
        'relative rounded-md transition-colors motion-reduce:transition-none',
        ownBranch && 'opacity-40',
        placement === 'inside' && 'bg-primary/15 ring-primary/40 ring-1 ring-inset',
      )}
      style={{ marginLeft: depth === 1 ? 30 : depth > 1 && depth <= 4 ? 16 : 0 }}
    >
      <InsertionLine active={placement === 'before'} />
      <PageRow {...props} hasChildren={!!children} expanded={expanded} />
      {expanded && (
        <PageBranch
          {...props}
          parent={page._id}
          depth={depth + 1}
          drag={ownBranch ? undefined : drag}
        />
      )}
      <InsertionLine active={placement === 'after'} after />
    </div>
  )
}

function InsertionLine({ active, after }: { active: boolean; after?: boolean }) {
  return (
    <div
      aria-hidden
      className={cn(
        'bg-primary pointer-events-none absolute inset-x-1 z-10 h-1 rounded-full transition-opacity duration-150 motion-reduce:transition-none',
        after ? '-bottom-0.5' : '-top-0.5',
        !active && 'opacity-0',
      )}
    />
  )
}

type PageRowProps = RowProps & { hasChildren: boolean; expanded: boolean }

function PageRow(props: PageRowProps) {
  const { page, hasChildren, expanded, toggle, current, visible, add, drag } = props
  const active = page._id === current?._id
  const name = page.label || page.title
  return (
    <PageMenu page={page}>
      <div
        className={cn(
          'group/page hover:bg-m3-surface-container-high relative flex min-w-0 items-center rounded-md transition-colors',
          active && 'bg-m3-surface-container-high',
        )}
      >
        {hasChildren && !visible && (
          <RippleButton
            variant='stealth'
            size='icon-sm'
            className='w-6 shrink-0'
            aria-expanded={expanded}
            aria-label={(expanded ? 'Collapse ' : 'Expand ') + name}
            onClick={() => toggle(page._id)}
          >
            <Accordion.Icon isExpanded={expanded} className='size-3' aria-hidden />
          </RippleButton>
        )}
        <PageEntry {...props} />
        <QuickTooltip text='New subpage' longPress={false}>
          <RippleButton
            variant='stealth'
            size='icon-sm'
            className='text-muted-foreground hover:text-foreground shrink-0 transition-opacity group-focus-within/page:opacity-100 group-hover/page:opacity-100 pointer-fine:opacity-0'
            aria-label={'New page under ' + page.title}
            onClick={() => add(page._id)}
          >
            <PlusIcon />
          </RippleButton>
        </QuickTooltip>
        {page.owned && (
          <TreeDropTargets
            id={'page-zone:' + page._id}
            data={{ pageId: page._id }}
            disabled={!drag || drag._id === page._id}
          />
        )}
      </div>
    </PageMenu>
  )
}

function PageEntry(
  { page, tree, current, hasChildren, visible, close, place }: PageRowProps,
) {
  const { setNodeRef, listeners } = useDraggable({ id: page._id, disabled: !page.owned })
  const name = page.label || page.title
  function move(event: KeyboardEvent) {
    if (!page.owned || !event.altKey || !event.key.startsWith('Arrow')) return
    event.preventDefault()
    const drop = keyboardTarget(tree, page, event.key)
    if (drop) place(page._id, drop, true)
  }
  return (
    <QuickTooltip text={page.title} longPress={false} delay={500}>
      <RippleButton
        ref={setNodeRef}
        variant='stealth'
        render={<Link href={pagePath(page._id)} draggable={false} />}
        aria-current={current?._id === page._id ? 'page' : undefined}
        aria-label={name}
        className={cn(
          'h-auto min-w-0 flex-1 shrink items-center justify-start gap-2 rounded-md px-2 py-2 text-start select-none',
          hasChildren && !visible && 'pl-0',
        )}
        onClick={close}
        onKeyDown={move}
        onPointerDown={event => {
          const grip = (event.target as Element).closest('[data-page-grip]')
          if (event.pointerType === 'touch' && !grip) return
          listeners?.onPointerDown(event)
        }}
      >
        <PageGrip page={page} parent={hasChildren} />
        <PageSummary page={page} searching={!!visible} />
      </RippleButton>
    </QuickTooltip>
  )
}

function PageGrip({ page, parent }: { page: Page; parent: boolean }) {
  return (
    <span
      data-page-grip={page.owned ? '' : undefined}
      className={cn(
        'relative flex size-5 shrink-0 items-center justify-center',
        page.owned && 'cursor-grab touch-none pointer-coarse:size-8',
      )}
      onTouchStart={event => {
        if (page.owned) event.stopPropagation()
      }}
    >
      <span
        className={cn('truncate transition-opacity',
          page.owned && 'group-hover/page:opacity-0 pointer-coarse:hidden')}
      >
        <PageIcon page={page} parent={parent} />
      </span>
      {page.owned && (
        <GripVerticalIcon className='text-muted-foreground absolute opacity-0 transition-opacity group-hover/page:opacity-100 pointer-coarse:opacity-100' />
      )}
    </span>
  )
}

function PageSummary({ page, searching }: { page: Page; searching: boolean }) {
  const name = page.label || page.title
  const preview = page.label && searching ? page.title : page.preview
  return (
    <span className='flex min-w-0 flex-1 flex-col gap-0.5'>
      <span className='flex items-center gap-1.5'>
        <span className='truncate'>
          {page.icon && page.owned && (
            <span className='hidden pointer-coarse:inline'>{page.icon} </span>
          )}
          {name}
        </span>
        <PageStatusDot page={page} />
      </span>
      <span className='text-muted-foreground flex min-w-0 items-center gap-1.5 text-xs'>
        <span className='shrink-0'>{formatRelativeTime(page.updatedAt)}</span>
        {preview && (
          <>
            <span>•</span>
            <span className='truncate font-normal'>{preview}</span>
          </>
        )}
      </span>
    </span>
  )
}
