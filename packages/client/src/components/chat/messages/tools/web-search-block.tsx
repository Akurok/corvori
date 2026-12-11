import { useToolExpansion } from '@/hooks/chat/tool-expansion'
import { useToolOutput } from '@/hooks/chat/tool-output'
import { toolBlockKey } from '@/lib/chat/tool-expansion'
import { parseOutputValue } from '@/lib/chat/tool-output'

import { LoadFullOutput } from './load-full-output'
import type { ToolRendererProps } from './tool-part-block'
import { ToolShell } from './tool-shell'

type SearchLink = { title: string; url: URL }

export function WebSearchBlock({ part, messageId, forceError }: ToolRendererProps) {
  const [open] = useToolExpansion(toolBlockKey(messageId, part.toolCallId))
  const hasOutput = part.state === 'output-available'
  const output = useToolOutput(part, messageId, {
    autoLoad: hasOutput && open === true,
  })

  return (
    <ToolShell
      part={part}
      messageId={messageId}
      forceError={forceError}
      label='Searched the web'
    >
      {hasOutput && <SearchResults {...output} />}
    </ToolShell>
  )
}

function SearchResults({
  output,
  truncated,
  loadError,
  loadFull,
  loadingFull,
}: ReturnType<typeof useToolOutput>) {
  const results = searchLinks(output)
  return (
    <>
      {results?.length ? <SearchResultList results={results} /> : null}
      {truncated && (
        loadError
          ? (
            <div className='text-xs'>
              <p role='alert' className='text-destructive'>{loadError}</p>
              <LoadFullOutput onLoad={loadFull} loading={loadingFull} />
            </div>
          )
          : <p role='status' className='text-muted-foreground text-xs'>Loading search results…</p>
      )}
      {!truncated && !results?.length && (
        <p className='text-muted-foreground text-xs'>
          {results ? 'No results found.' : 'Search results unavailable.'}
        </p>
      )}
    </>
  )
}

function SearchResultList({ results }: { results: SearchLink[] }) {
  return (
    <ul
      aria-label='Search results'
      className='bg-m3-surface-container max-h-60 overflow-y-auto rounded-md p-1 text-xs'
    >
      {results.map(({ title, url }, index) => (
        <li key={`${url.href}:${index}`}>
          <a
            href={url.href}
            target='_blank'
            rel='noopener noreferrer'
            className='hover:bg-m3-surface-container-high flex items-baseline gap-2 rounded-sm px-2 py-1.5 focus-visible:outline-offset-[-2px]'
          >
            <span className='min-w-0 flex-1 truncate' title={title}>{title}</span>
            <span className='text-muted-foreground max-w-3/4 shrink-0 text-right wrap-anywhere'>
              {url.hostname}
            </span>
          </a>
        </li>
      ))}
    </ul>
  )
}

function searchLinks(output: unknown): SearchLink[] | undefined {
  const response = parseOutputValue<{ results?: unknown }>(output)
  if (!Array.isArray(response?.results)) return undefined

  return response.results.flatMap((entry: unknown) => {
    const result = entry as { title?: unknown; url?: unknown } | null
    if (typeof result?.title !== 'string' || typeof result.url !== 'string') {
      return []
    }

    try {
      const url = new URL(result.url)
      if (url.protocol === 'https:' || url.protocol === 'http:') {
        return [{ title: result.title, url }]
      }
    } catch {
      // Some engines return malformed URLs.
    }
    return []
  })
}
