import { InputGroup, RippleButton, SearchInput } from '@/components/ui'
import { SearchIcon } from '@/components/ui/icons'
import { SegmentedSwitch } from '@/components/ui/segmented-switch'
import { useDebouncedCallback } from '@/hooks/debounce'
import { api } from '@cv/convex/_generated/api'
import type { Doc, Id } from '@cv/convex/_generated/dataModel'
import { MEMORY_PAGE_SIZE, MEMORY_TEXT_LIMIT } from '@cv/core/memory-model'
import { errorMessage } from '@cv/core/utils/errors'
import { useAction, usePaginatedQuery, useQuery } from 'convex/react'
import { type ReactNode, useState } from 'react'

import { MemoryRow, NewMemory } from './memory-editor'

type MemoryBankProps = { agentId: Id<'agents'> }
const SEARCH_MIN_MEMORIES = 3
const searchModes = [
  { value: 'keyword', label: 'Keyword' },
  { value: 'semantic', label: 'Semantic' },
] as const
type SearchMode = (typeof searchModes)[number]['value']

export function MemoryBank({ agentId }: MemoryBankProps) {
  const [mode, setMode] = useState<SearchMode>('keyword')
  const [search, setSearch] = useState('')
  const firstMemories = useQuery(api.memories.list, {
    agentId,
    paginationOpts: { cursor: null, numItems: SEARCH_MIN_MEMORIES },
  })
  const canSearch = (firstMemories?.page.length ?? 0) >= SEARCH_MIN_MEMORIES

  if (!canSearch && (mode !== 'keyword' || search)) selectMode('keyword')

  function selectMode(next: SearchMode) {
    setMode(next)
    setSearch('')
  }

  return (
    <div className='flex min-h-0 flex-1 flex-col gap-3'>
      <NewMemory agentId={agentId} />
      {canSearch && (
        <SegmentedSwitch
          value={mode}
          options={searchModes}
          onChange={selectMode}
          aria-label='Memory search mode'
          className='self-start'
        />
      )}
      {canSearch && mode === 'semantic'
        ? <SemanticMemorySearch agentId={agentId} />
        : (
          <>
            {canSearch && <KeywordMemorySearch onSearch={setSearch} />}
            <MemoryList key={search} agentId={agentId} search={search} />
          </>
        )}
    </div>
  )
}

function KeywordMemorySearch({ onSearch }: { onSearch: (query: string) => void }) {
  const [input, setInput] = useState('')
  const commitSearch = useDebouncedCallback(onSearch, 200)

  function updateSearch(value: string) {
    setInput(value)
    const query = value.trim()
    if (query) commitSearch.run(query)
    else commitSearch.flush('')
  }

  return (
    <SearchInput
      className='shrink-0'
      aria-label='Search memories'
      placeholder='Search memories…'
      maxLength={MEMORY_TEXT_LIMIT}
      value={input}
      onValueChange={updateSearch}
    />
  )
}

type SemanticRun =
  | { status: 'idle' | 'searching' }
  | { status: 'done'; hits: Id<'memoryVectors'>[] }
  | { status: 'error'; message: string }

function SemanticMemorySearch({ agentId }: MemoryBankProps) {
  const search = useAction(api.actions.memories.searchByMeaning)
  const [input, setInput] = useState('')
  const [run, setRun] = useState<SemanticRun>({ status: 'idle' })
  const query = input.trim()
  const busy = run.status === 'searching'

  const records = useQuery(
    api.memories.semanticResults,
    run.status === 'done' ? { agentId, hits: run.hits } : 'skip',
  )

  async function submit() {
    if (!query || busy) return
    setRun({ status: 'searching' })
    try {
      const hits = await search({ agentId, query })
      setRun({ status: 'done', hits })
    } catch (reason) {
      setRun({
        status: 'error',
        message: errorMessage(reason) ?? 'Semantic search failed. Try again.',
      })
    }
  }

  return (
    <>
      <InputGroup className='shrink-0' disabled={busy}>
        <InputGroup.Input
          type='search'
          aria-label='Semantic search'
          placeholder='Search by meaning…'
          maxLength={MEMORY_TEXT_LIMIT}
          value={input}
          className='pl-4'
          onValueChange={(value) => {
            setInput(value)
            setRun({ status: 'idle' })
          }}
          onKeyDown={(event) => {
            if (event.key !== 'Enter' || event.nativeEvent.isComposing) return
            event.preventDefault()
            void submit()
          }}
        />
        <InputGroup.Addon align='inline-end'>
          <InputGroup.Button
            aria-label='Search by meaning'
            title='Search by meaning'
            size='icon-sm'
            variant='stealth'
            disabled={!query}
            onClick={() => void submit()}
          >
            <SearchIcon />
          </InputGroup.Button>
        </InputGroup.Addon>
      </InputGroup>
      {run.status === 'idle'
        ? <MemoryList agentId={agentId} search='' />
        : (
          <MemoryResults agentId={agentId} records={records}>
            {run.status === 'error'
              ? <p role='alert' className='text-destructive py-3 text-sm'>{run.message}</p>
              : !records?.length && (
                <MemoryStatus>
                  {records ? 'No semantically similar memories.' : 'Searching by meaning…'}
                </MemoryStatus>
              )}
          </MemoryResults>
        )}
    </>
  )
}

function MemoryList({ agentId, search }: MemoryBankProps & { search: string }) {
  const { results, status, loadMore } = usePaginatedQuery(
    api.memories.list,
    { agentId, search },
    { initialNumItems: MEMORY_PAGE_SIZE },
  )

  return (
    <MemoryResults agentId={agentId} records={results}>
      {!results.length && (
        <MemoryStatus>
          {status === 'LoadingFirstPage'
            ? 'Loading memories…'
            : search
            ? 'No matching memories.'
            : 'No memories yet.'}
        </MemoryStatus>
      )}
      {(status === 'CanLoadMore' || status === 'LoadingMore') && (
        <RippleButton
          className='mt-2'
          type='button'
          size='sm'
          variant='outline'
          disabled={status === 'LoadingMore'}
          onClick={() => loadMore(MEMORY_PAGE_SIZE)}
        >
          {status === 'LoadingMore' ? 'Loading…' : 'Load more'}
        </RippleButton>
      )}
    </MemoryResults>
  )
}

type MemoryResultsProps = MemoryBankProps & {
  records?: Doc<'agentMemories'>[]
  children?: ReactNode
}

function MemoryResults({ agentId, records, children }: MemoryResultsProps) {
  return (
    <div className='min-h-0 flex-1 overflow-y-auto overscroll-contain border-t'>
      {!!records?.length && (
        <ul className='divide-y' aria-label='Saved memories'>
          {records.map((record) => (
            <MemoryRow key={record._id} agentId={agentId} record={record} />
          ))}
        </ul>
      )}
      {children}
    </div>
  )
}

function MemoryStatus({ children }: { children: ReactNode }) {
  return <p role='status' className='text-muted-foreground py-3 text-sm'>{children}</p>
}
