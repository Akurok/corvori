import { PlusIcon, XIcon } from '@/components/ui/icons'
import { cn } from '@/lib/utils'
import { type BrowserTabInfo, browserUrl } from '@cv/core/browser'
import { closestCenter, DndContext, type DragEndEvent, type Modifier, PointerSensor, TouchSensor, useSensor, useSensors } from '@dnd-kit/core'
import { arrayMove, horizontalListSortingStrategy, SortableContext, useSortable } from '@dnd-kit/sortable'
import { type KeyboardEvent, useEffect, useRef, useState } from 'react'

const restrictToHorizontalAxis: Modifier = ({ transform }) => ({
  ...transform,
  y: 0,
})

export type TabSelectionIntent = {
  base?: string
  target: string
}

/** Filter out tabs optimistically closed by the user while the close is in flight. */
export function visibleBrowserTabs(
  connected: boolean,
  tabs: BrowserTabInfo[],
  closingIds: readonly string[],
) {
  if (!connected || !closingIds.length) return tabs
  return tabs.filter(tab => !closingIds.includes(tab.id))
}

/** Resolve the active sidebar tab without dropping to Session while a switch is in flight. */
export function resolveSelectedTab(
  connected: boolean,
  serverSelected: string | undefined,
  tabs: readonly BrowserTabInfo[],
  intent?: TabSelectionIntent,
) {
  const liveSelected = serverSelected && tabs.some(tab => tab.id === serverSelected)
    ? serverSelected
    : undefined
  if (!connected || !intent) return liveSelected ?? 'session'
  const matchesBase = serverSelected === intent.base
  if (intent.target === 'new') {
    return matchesBase || liveSelected === undefined ? 'new' : liveSelected
  }
  if (intent.target === 'session') {
    return matchesBase ? 'session' : (liveSelected ?? 'session')
  }
  if (
    (matchesBase || liveSelected === undefined)
    && tabs.some(tab => tab.id === intent.target)
  ) {
    return intent.target
  }
  return liveSelected ?? 'session'
}

/** Pick the tab to show after closing `tabId`: left neighbor, next tab, or `'new'` when last. */
export function nextTabAfterClose(
  tabs: readonly BrowserTabInfo[],
  tabId: string,
) {
  const index = tabs.findIndex(tab => tab.id === tabId)
  if (index === -1) return undefined
  const remaining = tabs.filter(tab => tab.id !== tabId)
  return remaining[index > 0 ? index - 1 : 0]?.id ?? 'new'
}

export function sidebarTabId(prefix: string, value: string) {
  return `${prefix}-tab-${value}`
}

export function sidebarPanelId(prefix: string, value: string) {
  return `${prefix}-panel-${value}`
}

type BrowserTabBarProps = {
  idPrefix: string
  tabs: BrowserTabInfo[]
  selected: string
  draft: boolean
  control: boolean
  isOpen: boolean
  onSelect: (value: string) => void
  onClose: (tabId: string) => void
  onReorder: (tabId: string, index: number) => void
  onNewTab: () => void
}

function tabLabel(tab: BrowserTabInfo) {
  return tab.title || browserUrl(tab.url)?.host || 'Page'
}

function handleTabListKeyDown(event: KeyboardEvent<HTMLDivElement>) {
  const keys = ['ArrowLeft', 'ArrowRight', 'Home', 'End']
  if (!keys.includes(event.key)) return

  const tabs = Array.from(
    event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]'),
  )
  const index = tabs.indexOf(document.activeElement as HTMLButtonElement)
  if (index === -1 || !tabs.length) return

  event.preventDefault()

  const next = event.key === 'Home'
    ? 0
    : event.key === 'End'
    ? tabs.length - 1
    : (index + (event.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length

  tabs[next].focus()
  tabs[next].click()
}

type SortableBrowserTabProps = {
  idPrefix: string
  tab: BrowserTabInfo
  active: boolean
  control: boolean
  draggable: boolean
  onSelect: (id: string) => void
  onClose: (id: string) => void
}

function SortableBrowserTab({
  idPrefix,
  tab,
  active,
  control,
  draggable,
  onSelect,
  onClose,
}: SortableBrowserTabProps) {
  const {
    attributes,
    listeners,
    setNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({ id: tab.id, disabled: !draggable })

  // Preserve WAI-ARIA tab semantics over dnd-kit's default button role.
  const tabProps = { ...attributes, role: 'tab' as const, tabIndex: active ? 0 : -1 }
  const name = tabLabel(tab)
  const style = {
    transform: transform ? `translate3d(${transform.x}px, 0, 0)` : undefined,
    transition,
  }

  return (
    <div
      ref={setNodeRef}
      style={style}
      data-slot='browser-tab'
      className={cn(
        'relative flex h-8 shrink-0 items-center rounded-full transition-colors select-none',
        active
          ? 'bg-m3-secondary text-m3-on-secondary'
          : 'text-muted-foreground hover:bg-m3-surface-container-high hover:text-foreground',
        isDragging && 'z-10 shadow-sm',
      )}
    >
      <button
        type='button'
        {...tabProps}
        {...(draggable ? listeners : undefined)}
        id={sidebarTabId(idPrefix, tab.id)}
        aria-selected={active}
        aria-controls={sidebarPanelId(idPrefix, tab.id)}
        title={tab.url}
        onClick={() => onSelect(tab.id)}
        onAuxClick={event => {
          if (control && event.button === 1) {
            event.preventDefault()
            onClose(tab.id)
          }
        }}
        className={cn(
          'focus-visible:outline-primary flex h-full min-w-16 items-center rounded-full pl-3 text-sm font-medium outline-none focus-visible:outline-2 focus-visible:-outline-offset-2',
          control ? 'pr-7' : 'pr-3',
          draggable ? (isDragging ? 'cursor-grabbing' : 'cursor-grab') : 'cursor-pointer',
        )}
      >
        <span className='max-w-36 truncate'>{name}</span>
      </button>
      {control && (
        <button
          type='button'
          aria-label={'Close ' + name}
          onPointerDown={event => event.stopPropagation()}
          onClick={event => {
            event.stopPropagation()
            onClose(tab.id)
          }}
          className='focus-visible:outline-primary absolute right-1.5 flex size-5 items-center justify-center rounded-full opacity-75 transition-[background-color,opacity] hover:bg-current/15 hover:opacity-100 focus-visible:outline-2'
        >
          <XIcon className='size-3' />
        </button>
      )}
    </div>
  )
}

type StaticTabProps = {
  idPrefix: string
  value: string
  label: string
  active: boolean
  onSelect: (value: string) => void
}

function StaticTab({ idPrefix, value, label, active, onSelect }: StaticTabProps) {
  return (
    <button
      type='button'
      role='tab'
      id={sidebarTabId(idPrefix, value)}
      aria-selected={active}
      aria-controls={sidebarPanelId(idPrefix, value)}
      tabIndex={active ? 0 : -1}
      onClick={() => onSelect(value)}
      className={cn(
        'focus-visible:outline-primary flex h-8 shrink-0 cursor-pointer items-center rounded-full px-3 text-sm font-medium whitespace-nowrap transition-colors outline-none select-none focus-visible:outline-2 focus-visible:-outline-offset-2',
        active
          ? 'bg-m3-secondary text-m3-on-secondary'
          : 'text-muted-foreground hover:bg-m3-surface-container-high hover:text-foreground',
      )}
    >
      {label}
    </button>
  )
}

function scrollActiveTabIntoView(list: HTMLElement | null) {
  const active = list?.querySelector<HTMLElement>('[aria-selected="true"]')
  if (!list || !active) return
  const listRect = list.getBoundingClientRect()
  const tabRect = active.getBoundingClientRect()
  const pad = 4
  if (tabRect.left < listRect.left + pad) {
    list.scrollLeft -= listRect.left + pad - tabRect.left
  } else if (tabRect.right > listRect.right - pad) {
    list.scrollLeft += tabRect.right - (listRect.right - pad)
  }
}

export function BrowserTabBar({
  idPrefix,
  tabs,
  selected,
  draft,
  control,
  isOpen,
  onSelect,
  onClose,
  onReorder,
  onNewTab,
}: BrowserTabBarProps) {
  const listRef = useRef<HTMLDivElement>(null)
  const [optimistic, setOptimistic] = useState<{
    base: BrowserTabInfo[]
    items: BrowserTabInfo[]
  }>()

  const orderedTabs = optimistic?.base === tabs ? optimistic.items : tabs
  const canReorder = control && orderedTabs.length > 1

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 200, tolerance: 5 } }),
  )

  useEffect(() => {
    if (!isOpen) return
    scrollActiveTabIntoView(listRef.current)
  }, [selected, isOpen])

  function handleDragEnd({ active, over }: DragEndEvent) {
    if (!over || active.id === over.id) return
    const from = orderedTabs.findIndex(tab => tab.id === active.id)
    const to = orderedTabs.findIndex(tab => tab.id === over.id)
    if (from === -1 || to === -1 || from === to) return
    setOptimistic({ base: tabs, items: arrayMove(orderedTabs, from, to) })
    onReorder(String(active.id), to)
  }

  return (
    <div className='bg-muted mx-3 mt-2 flex min-w-0 items-center gap-1 rounded-full p-1'>
      <div
        ref={listRef}
        role='tablist'
        aria-label='Session details'
        onKeyDown={handleTabListKeyDown}
        onWheel={event => {
          const el = event.currentTarget
          if (!event.deltaY || el.scrollWidth <= el.clientWidth) return
          el.scrollLeft += event.deltaY
        }}
        className='flex min-w-0 scrollbar-none items-center gap-1 overflow-x-auto rounded-full [&::-webkit-scrollbar]:hidden'
      >
        <StaticTab
          idPrefix={idPrefix}
          value='session'
          label='Session'
          active={selected === 'session'}
          onSelect={onSelect}
        />
        <DndContext
          sensors={sensors}
          collisionDetection={closestCenter}
          modifiers={[restrictToHorizontalAxis]}
          onDragEnd={handleDragEnd}
        >
          <SortableContext
            items={orderedTabs.map(tab => tab.id)}
            strategy={horizontalListSortingStrategy}
          >
            {orderedTabs.map(tab => (
              <SortableBrowserTab
                key={tab.id}
                idPrefix={idPrefix}
                tab={tab}
                active={selected === tab.id}
                control={control}
                draggable={canReorder}
                onSelect={onSelect}
                onClose={onClose}
              />
            ))}
          </SortableContext>
        </DndContext>
      </div>
      {control && (
        <button
          type='button'
          id={sidebarTabId(idPrefix, 'new')}
          aria-label='New tab'
          aria-pressed={draft}
          onClick={onNewTab}
          className={cn(
            'focus-visible:outline-primary flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-full transition-colors outline-none focus-visible:outline-2 focus-visible:-outline-offset-2',
            draft
              ? 'bg-m3-secondary text-m3-on-secondary'
              : 'text-muted-foreground hover:bg-m3-surface-container-high hover:text-foreground',
          )}
        >
          <PlusIcon className='size-4' />
        </button>
      )}
    </div>
  )
}
