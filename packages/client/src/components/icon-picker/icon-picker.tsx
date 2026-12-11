import { Input } from '@/components/ui/input'
import { Popover } from '@/components/ui/popover'
import { RippleButton } from '@/components/ui/ripple-button'
import { Tooltip } from '@/components/ui/tooltip'
import { useDebouncedState } from '@/hooks/debounce'
import { cn } from '@/lib/utils'
import { Folder01Icon, ScrollTextIcon } from '@hugeicons/core-free-icons'
import { HugeiconsIcon } from '@hugeicons/react'
import Fuse from 'fuse.js'
import { memo, useCallback, useMemo, useRef, useState } from 'react'
import { Virtualizer, type VirtualizerHandle } from 'virtua'

import { type IconData, useIconCatalog } from './icon-catalog'

export const DEFAULT_FOLDER_ICON = 'folder-01'

const defaultIcons = new Map([
  [DEFAULT_FOLDER_ICON, Folder01Icon],
  ['scroll-text', ScrollTextIcon],
])

export function IconSvg({
  name,
  className,
}: {
  name: string
  className?: string
}) {
  const defaultIcon = defaultIcons.get(name)
  const catalog = useIconCatalog(!defaultIcon)
  const customIcon = typeof catalog === 'object' ? catalog.byName.get(name) : undefined
  const icon = defaultIcon ?? customIcon
  if (!icon) return null
  return <HugeiconsIcon icon={icon} size={16} className={className} aria-hidden='true' />
}

type IconRow = { type: 'icons'; items: IconData[] }
type Row = { type: 'group'; name: string } | IconRow

const COLS = 8
const PAGE_ROWS = 30
const SCROLL_THRESHOLD = 300

function iconRows(icons: IconData[]): IconRow[] {
  const rows: IconRow[] = []
  for (let i = 0; i < icons.length; i += COLS) {
    rows.push({ type: 'icons', items: icons.slice(i, i + COLS) })
  }
  return rows
}

function groupedRows(icons: IconData[]): Row[] {
  const groups = new Map<string, IconData[]>()
  for (const icon of icons) {
    const name = icon.name.charAt(0).toUpperCase()
    const group = groups.get(name)
    if (group) group.push(icon)
    else groups.set(name, [icon])
  }
  return [...groups].flatMap(([name, items]): Row[] => [
    { type: 'group', name },
    ...iconRows(items),
  ])
}

export type IconPickerProps = {
  value?: string | null
  onValueChange?: (value: string) => void
  side?: 'top' | 'bottom' | 'left' | 'right'
  align?: 'start' | 'center' | 'end'
}

export function IconPicker({
  value,
  onValueChange,
  side = 'bottom',
  align = 'start',
}: IconPickerProps) {
  const [open, setOpen] = useState(false)
  const [search, setSearch] = useState('')
  const [debouncedSearch, setDebouncedSearch] = useDebouncedState('', 200)
  const catalog = useIconCatalog(open)
  const icons = typeof catalog === 'object' ? catalog.icons : undefined
  const scrollRef = useRef<HTMLDivElement>(null)
  const virtuaRef = useRef<VirtualizerHandle>(null)

  const fuse = useMemo(
    () =>
      icons
        ? new Fuse(icons, {
          keys: ['name', 'tags'],
          threshold: 0.3,
          ignoreLocation: true,
        })
        : null,
    [icons],
  )

  const rows = useMemo<Row[]>(() => {
    if (!icons || !fuse) return []
    const query = debouncedSearch.trim()
    return query ? iconRows(fuse.search(query).map((r) => r.item)) : groupedRows(icons)
  }, [icons, fuse, debouncedSearch])

  const [rowLimit, setRowLimit] = useState(PAGE_ROWS)
  const [prevRows, setPrevRows] = useState(rows)

  if (rows !== prevRows) {
    setPrevRows(rows)
    if (rowLimit !== PAGE_ROWS) setRowLimit(PAGE_ROWS)
  }

  const visibleRows = rows.slice(0, rowLimit)
  const hasMore = rowLimit < rows.length

  const handleScroll = useCallback(() => {
    const v = virtuaRef.current
    if (!v || !hasMore) return
    if (v.scrollOffset + v.viewportSize >= v.scrollSize - SCROLL_THRESHOLD) {
      setRowLimit((l) => l + PAGE_ROWS)
    }
  }, [hasMore])

  const handleSearchChange = useCallback(
    (e: React.ChangeEvent<HTMLInputElement>) => {
      setSearch(e.target.value)
      setDebouncedSearch(e.target.value, 200)
    },
    [setDebouncedSearch],
  )

  const handleSelect = useCallback(
    (name: string) => {
      onValueChange?.(name)
      setOpen(false)
    },
    [onValueChange],
  )

  const handleOpenChange = useCallback(
    (isOpen: boolean) => {
      setOpen(isOpen)
      if (!isOpen) {
        setSearch('')
        setDebouncedSearch('', 0)
      }
    },
    [setDebouncedSearch],
  )

  return (
    <Popover open={open} onOpenChange={handleOpenChange}>
      <Popover.Trigger
        render={<RippleButton variant='input' size='icon' />}
        aria-label='Choose icon'
        title='Choose icon'
      >
        {value
          ? <IconSvg name={value} className='size-4' />
          : (
            <span className='text-muted-foreground text-[10px] leading-none'>
              icon
            </span>
          )}
      </Popover.Trigger>
      <Popover.Content className='w-75 gap-2 p-2' side={side} align={align}>
        <Input
          value={search}
          onChange={handleSearchChange}
          placeholder='Search icons…'
          className='h-8 text-sm'
        />
        <Tooltip.Provider delay={500}>
          <div ref={scrollRef} className='max-h-64 overflow-y-auto'>
            {catalog === 'error'
              ? (
                <p
                  className='text-muted-foreground py-6 text-center text-xs'
                  role='status'
                >
                  Could not load icons. Close and reopen the picker to retry.
                </p>
              )
              : !icons
              ? (
                <p className='text-muted-foreground py-6 text-center text-xs'>
                  Loading…
                </p>
              )
              : rows.length === 0
              ? (
                <p className='text-muted-foreground py-6 text-center text-xs'>
                  No icons found
                </p>
              )
              : (
                <Virtualizer
                  ref={virtuaRef}
                  scrollRef={scrollRef as React.RefObject<HTMLElement>}
                  data={visibleRows}
                  onScroll={handleScroll}
                >
                  {(row) =>
                    row.type === 'group' ? <GroupHeader name={row.name} /> : (
                      <IconsRow
                        icons={row.items}
                        value={value}
                        onSelect={handleSelect}
                      />
                    )}
                </Virtualizer>
              )}
          </div>
        </Tooltip.Provider>
      </Popover.Content>
    </Popover>
  )
}

function GroupHeader({ name }: { name: string }) {
  return (
    <div className='px-1 pt-2 pb-0.5'>
      <p className='text-muted-foreground text-[11px] font-medium capitalize'>
        {name}
      </p>
    </div>
  )
}

function IconsRow({
  icons,
  value,
  onSelect,
}: {
  icons: IconData[]
  value?: string | null
  onSelect: (name: string) => void
}) {
  return (
    <div className='grid grid-cols-8 gap-0.5 py-0.5'>
      {icons.map((icon) => (
        <IconCell
          key={icon.name}
          icon={icon}
          isSelected={icon.name === value}
          onSelect={onSelect}
        />
      ))}
    </div>
  )
}

const IconCell = memo(function IconCell({
  icon,
  isSelected,
  onSelect,
}: {
  icon: IconData
  isSelected: boolean
  onSelect: (name: string) => void
}) {
  return (
    <Tooltip longPress>
      <Tooltip.Trigger
        aria-label={icon.name}
        aria-pressed={isSelected}
        className={cn(
          'flex size-8 cursor-pointer items-center justify-center rounded-md transition-colors',
          'hover:bg-m3-surface-container-high',
          isSelected && 'bg-primary/15 text-primary',
        )}
        onClick={() => onSelect(icon.name)}
      >
        <HugeiconsIcon icon={icon.icon} size={16} aria-hidden='true' />
      </Tooltip.Trigger>
      <Tooltip.Content>{icon.name}</Tooltip.Content>
    </Tooltip>
  )
})
