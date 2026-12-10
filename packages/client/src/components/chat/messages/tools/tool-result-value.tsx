import { CopyButton } from '@/components/ui/copy-button'
import { RippleButton } from '@/components/ui/ripple-button'
import { isJsonContainer, isJsonRecord, parseResultJson } from '@/lib/chat/result-json'
import { cn } from '@/lib/utils'
import { Tabs as TabsPrimitive } from '@base-ui/react/tabs'
import { type ReactNode, useMemo, useState } from 'react'

import { CollapsibleBlock } from '../collapsible-block'

const PAGE_SIZE = 10
const COLLAPSE_TEXT_LENGTH = 2_000

export type ResultViewMode = 'tree' | 'raw'

/** Checks whether a tool output value can be rendered as a JSON tree. */
export function hasJsonResult(value: unknown): boolean {
  return (
    isJsonContainer(value)
    || (typeof value === 'string' && parseResultJson(value) !== undefined)
  )
}

/** Compact segmented switch toggling between tree and raw JSON views. */
export function ResultViewSwitch({
  value,
  onChange,
  className,
}: {
  value: ResultViewMode
  onChange: (value: ResultViewMode) => void
  className?: string
}) {
  return (
    <TabsPrimitive.Root
      value={value}
      onValueChange={(next) => {
        if (next === 'tree' || next === 'raw') onChange(next)
      }}
      className={cn('shrink-0', className)}
    >
      <TabsPrimitive.List
        aria-label='Output format'
        data-slot='result-view-switch'
        className='bg-m3-surface-container border-border relative inline-flex items-center rounded-lg border p-0.5 text-xs'
      >
        <TabsPrimitive.Indicator
          className='bg-m3-surface-container-highest pointer-events-none absolute rounded-md shadow-xs transition-[left,right] duration-150 ease-out motion-reduce:transition-none'
          style={{
            left: 'var(--active-tab-left)',
            right: 'var(--active-tab-right)',
            top: 'var(--active-tab-top)',
            bottom: 'var(--active-tab-bottom)',
          }}
        />
        {(['tree', 'raw'] as const).map((mode) => (
          <TabsPrimitive.Tab
            key={mode}
            value={mode}
            className='text-muted-foreground hover:text-foreground data-active:text-foreground focus-visible:ring-ring relative z-10 cursor-pointer rounded-md px-2 py-0.5 leading-4 font-medium transition-colors outline-none focus-visible:ring-1'
          >
            {mode === 'tree' ? 'Tree' : 'Raw'}
          </TabsPrimitive.Tab>
        ))}
      </TabsPrimitive.List>
    </TabsPrimitive.Root>
  )
}

export function ResultDisclosure({
  label,
  shimmer = false,
  open,
  onOpenChange,
  children,
}: {
  label: string
  shimmer?: boolean
  open?: boolean
  onOpenChange?: (open: boolean) => void
  children?: ReactNode
}) {
  return (
    <CollapsibleBlock
      data-slot='result-disclosure'
      dense
      alwaysShowChevron
      shimmer={shimmer}
      open={open}
      onOpenChange={onOpenChange}
      className='overflow-visible border-0'
      headerClassName='px-0'
      triggerClassName='group/disclosure gap-1.5 px-2.5'
      labelClassName={shimmer
        ? undefined
        : 'transition-colors group-hover/disclosure:text-foreground group-focus-visible/disclosure:text-foreground'}
      bodyClassName='pt-1 pr-0 pb-1 pl-4'
      label={label}
    >
      {children}
    </CollapsibleBlock>
  )
}

export function RawToolValue({ value }: { value: unknown }) {
  const formatted = useMemo(
    () => (typeof value === 'string' ? value : JSON.stringify(value, null, 2)),
    [value],
  )
  const multiline = formatted.includes('\n')
  return (
    <div className='group/raw bg-m3-surface-container relative grid max-h-96 overflow-auto rounded-md border'>
      <pre className='col-start-1 row-start-1 py-1.5 pr-9 pl-2.5 text-xs wrap-anywhere whitespace-pre-wrap select-text'>
        {formatted}
      </pre>
      {formatted.length > 0 && (
        <div
          className={cn(
            'pointer-events-none z-10 col-start-1 row-start-1 flex justify-end self-stretch',
            multiline ? 'items-start' : 'items-center',
          )}
        >
          <CopyButton
            value={formatted}
            aria-label='Copy value'
            tooltipSide='left'
            className={cn(
              'bg-m3-surface-container/90 pointer-events-auto mr-1.5 opacity-0 backdrop-blur-sm transition-opacity group-focus-within/raw:opacity-100 group-hover/raw:opacity-100 [&_svg]:size-3.5! [@media(hover:none)]:opacity-100',
              multiline && 'sticky top-1.5 my-1.5',
            )}
          />
        </div>
      )}
    </div>
  )
}

export function ResultText({ text }: { text: string }) {
  if (text.length <= COLLAPSE_TEXT_LENGTH) return <RawToolValue value={text} />

  return (
    <ResultDisclosure label='Text output'>
      <RawToolValue value={text} />
    </ResultDisclosure>
  )
}

export function ToolResultValue({
  value,
  mode = 'tree',
}: {
  value: unknown
  mode?: ResultViewMode
}) {
  const json = useMemo(() => {
    if (mode === 'raw') return undefined
    return typeof value === 'string' ? parseResultJson(value) : value
  }, [mode, value])

  if (mode === 'raw') return <RawToolValue value={value} />
  if (isJsonContainer(json)) return <JsonValue value={json} />
  if (typeof value === 'string') return <ResultText text={value} />
  return <RawToolValue value={value} />
}

function JsonValue({ value }: { value: unknown }) {
  if (Array.isArray(value)) return <JsonArray items={value} />
  if (isJsonRecord(value)) return <JsonFields record={value} />
  if (typeof value === 'string') {
    if (value.length > COLLAPSE_TEXT_LENGTH) return <ResultText text={value} />
    return <span className='whitespace-pre-wrap select-text'>{value || '""'}</span>
  }
  return <code className='select-text'>{JSON.stringify(value)}</code>
}

function fieldLabel(key: string) {
  const words = key.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replaceAll('_', ' ')
  return words ? words[0].toUpperCase() + words.slice(1) : '""'
}

function JsonFields({ record }: { record: Record<string, unknown> }) {
  const [limit, setLimit] = useState(PAGE_SIZE)
  const entries = Object.entries(record)
  const visible = entries.slice(0, limit)
  const scalars = visible.filter(([, value]) => !isJsonContainer(value))
  const nested = visible.filter(([, value]) => isJsonContainer(value))
  if (!entries.length) return <code className='px-2.5 select-text'>{'{}'}</code>

  return (
    <div className='flex min-w-0 flex-col gap-1 text-xs wrap-anywhere'>
      {scalars.length > 0 && (
        <dl className='grid gap-x-3 gap-y-1 px-2.5 py-1 select-text sm:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]'>
          {scalars.map(([key, value]) => (
            <div key={key} className='contents'>
              <dt className='text-muted-foreground'>{fieldLabel(key)}</dt>
              <dd>
                <JsonValue value={value} />
              </dd>
            </div>
          ))}
        </dl>
      )}
      {nested.map(([key, value]) => (
        <ResultDisclosure key={key} label={fieldLabel(key)}>
          <JsonValue value={value} />
        </ResultDisclosure>
      ))}
      <ShowMore total={entries.length} limit={limit} onMore={setLimit} />
    </div>
  )
}

/** Finds the columns of a collection of records with the same scalar keys. */
function tableColumns(items: unknown[]) {
  const first = items[0]
  if (!isJsonRecord(first)) return
  const columns = Object.keys(first)
  if (!columns.length) return

  const matches = items.every((item) =>
    isJsonRecord(item) && Object.keys(item).length === columns.length
    && columns.every((key) => Object.hasOwn(item, key) && !isJsonContainer(item[key]))
  )
  if (matches) return columns
}

function JsonArray({ items }: { items: unknown[] }) {
  const [limit, setLimit] = useState(PAGE_SIZE)
  const columns = useMemo(() => tableColumns(items), [items])
  if (!items.length) return <code className='px-2.5 select-text'>[]</code>

  const visible = items.slice(0, limit)
  const allContainers = visible.every(isJsonContainer)
  return (
    <div className='flex flex-col gap-1 text-xs wrap-anywhere'>
      {columns
        ? <JsonTable rows={visible as Record<string, unknown>[]} columns={columns} />
        : allContainers
        ? (
          <div className='flex flex-col gap-1'>
            {visible.map((value, index) => (
              <ResultDisclosure key={index} label={`Item ${index + 1}`}>
                <JsonValue value={value} />
              </ResultDisclosure>
            ))}
          </div>
        )
        : (
          <ol className='list-inside list-decimal space-y-1 px-2.5 select-text'>
            {visible.map((value, index) => (
              <li key={index}>
                {isJsonContainer(value)
                  ? (
                    <ResultDisclosure label={`Item ${index + 1}`}>
                      <JsonValue value={value} />
                    </ResultDisclosure>
                  )
                  : <JsonValue value={value} />}
              </li>
            ))}
          </ol>
        )}
      <ShowMore total={items.length} limit={limit} onMore={setLimit} />
    </div>
  )
}

function JsonTable({
  rows,
  columns,
}: {
  rows: Record<string, unknown>[]
  columns: string[]
}) {
  return (
    <div className='overflow-x-auto px-0.5'>
      <table className='w-full text-left text-xs select-text'>
        <thead className='text-muted-foreground'>
          <tr>
            {columns.map((key) => (
              <th className='px-2 py-1' key={key} scope='col'>{fieldLabel(key)}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, index) => (
            <tr key={index} className='border-border border-t align-top'>
              {columns.map((key) => (
                <td className='px-2 py-1' key={key}>
                  <JsonValue value={row[key]} />
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

function ShowMore({
  total,
  limit,
  onMore,
}: {
  total: number
  limit: number
  onMore: (limit: number) => void
}) {
  if (limit >= total) return null

  return (
    <RippleButton
      size='sm'
      type='button'
      variant='stealth'
      className='text-muted-foreground hover:text-foreground w-full justify-start rounded-lg px-2.5 text-xs font-normal'
      onClick={() => onMore(limit + PAGE_SIZE)}
    >
      Show more ({total - limit} remaining)
    </RippleButton>
  )
}
