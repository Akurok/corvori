import { RippleButton } from '@/components/ui/ripple-button'
import { isJsonContainer, isJsonRecord, parseResultJson } from '@/lib/chat/result-json'
import { type ReactNode, useMemo, useState } from 'react'

const PAGE_SIZE = 10
const COLLAPSE_TEXT_LENGTH = 2_000

export function ResultDisclosure({
  label,
  children,
}: {
  label: string
  children: ReactNode
}) {
  const [open, setOpen] = useState(false)

  return (
    <details onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary className='text-muted-foreground cursor-pointer py-1 text-xs wrap-anywhere'>
        {label}
      </summary>
      {open && <div className='border-border ml-1 border-l pl-3'>{children}</div>}
    </details>
  )
}

export function RawToolValue({ value }: { value: unknown }) {
  return (
    <pre className='bg-background rounded max-h-96 overflow-auto px-2 py-1 text-xs wrap-anywhere whitespace-pre-wrap'>
      {typeof value === 'string' ? value : JSON.stringify(value, null, 2)}
    </pre>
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

export function RawJsonDisclosure({ value }: { value: unknown }) {
  return (
    <ResultDisclosure label='Raw JSON'>
      <RawToolValue value={value} />
    </ResultDisclosure>
  )
}

export function ToolResultValue({
  value,
  showRawJson = true,
}: {
  value: unknown
  showRawJson?: boolean
}) {
  const json = typeof value === 'string' ? parseResultJson(value) : value

  if (isJsonContainer(json)) {
    return (
      <>
        <JsonValue value={json} />
        {showRawJson && <RawJsonDisclosure value={value} />}
      </>
    )
  }
  if (typeof value === 'string') return <ResultText text={value} />
  return <RawToolValue value={value} />
}

function JsonValue({ value }: { value: unknown }) {
  if (Array.isArray(value)) return <JsonArray items={value} />
  if (isJsonRecord(value)) return <JsonFields record={value} />
  if (typeof value === 'string') {
    if (value.length > COLLAPSE_TEXT_LENGTH) return <ResultText text={value} />
    return <span className='whitespace-pre-wrap'>{value || '""'}</span>
  }
  return <code>{JSON.stringify(value)}</code>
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
  if (!entries.length) return <code>{'{}'}</code>

  return (
    <div className='min-w-0 text-xs wrap-anywhere'>
      {scalars.length > 0 && (
        <dl className='grid gap-x-3 gap-y-1 sm:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]'>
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
  if (!items.length) return <code>[]</code>

  const visible = items.slice(0, limit)
  return (
    <div className='space-y-1 text-xs wrap-anywhere'>
      {columns
        ? <JsonTable rows={visible as Record<string, unknown>[]} columns={columns} />
        : (
          <ol className='list-decimal space-y-1 pl-5'>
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
    <div className='overflow-x-auto'>
      <table className='w-full text-left text-xs'>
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
      className='text-muted-foreground px-1 text-xs'
      onClick={() => onMore(limit + PAGE_SIZE)}
    >
      Show more ({total - limit} remaining)
    </RippleButton>
  )
}
