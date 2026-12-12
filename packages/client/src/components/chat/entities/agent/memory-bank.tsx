import { RippleButton, SearchInput } from '@/components/ui'
import { SegmentedSwitch } from '@/components/ui/segmented-switch'
import { useDebouncedCallback } from '@/hooks/debounce'
import { api } from '@cv/convex/_generated/api'
import type { Doc, Id } from '@cv/convex/_generated/dataModel'
import { MEMORY_PAGE_SIZE, MEMORY_TEXT_LIMIT } from '@cv/core/memory-model'
import { errorMessage } from '@cv/core/utils/errors'
import { usePaginatedQuery, useQuery } from 'convex-helpers/react/cache/hooks'
import { useAction } from 'convex/react'
import { memo, type ReactNode, useEffect, useRef, useState } from 'react'

import { MemoryRow, NewMemory } from './memory-editor'

type MemoryBankProps = { agentId: Id<'agents'> }

const searchModes = [
  { value: 'keyword', label: 'Keyword' },
  { value: 'semantic', label: 'Semantic' },
] as const

type SearchMode = (typeof searchModes)[number]['value']

type SemanticRun =
  | { status: 'idle' | 'searching' }
  | { status: 'done'; hits: Id<'memoryVectors'>[] }
  | { status: 'error'; message: string }

type ActiveSemanticRun = Exclude<SemanticRun, { status: 'idle' }>

const IDLE_RUN: SemanticRun = { status: 'idle' }

export function MemoryBank({ agentId }: MemoryBankProps) {
  const [mode, setMode] = useState<SearchMode>('keyword')
  const [search, setSearch] = useState('')
  const [semanticRun, setSemanticRun] = useState<SemanticRun>(IDLE_RUN)

  function selectMode(next: SearchMode) {
    setMode(next)
    setSearch('')
    setSemanticRun(IDLE_RUN)
  }

  const activeSemanticRun = mode === 'semantic' && semanticRun.status !== 'idle'
    ? semanticRun
    : undefined

  return (
    <div className='flex min-h-0 flex-1 flex-col gap-3 p-4'>
      <NewMemory agentId={agentId} />
      <SegmentedSwitch
        value={mode}
        options={searchModes}
        onChange={selectMode}
        aria-label='Memory search mode'
        className='self-start'
      />
      {mode === 'semantic'
        ? (
          <SemanticMemorySearch
            agentId={agentId}
            busy={semanticRun.status === 'searching'}
            onRunChange={setSemanticRun}
          />
        )
        : <KeywordMemorySearch onSearch={setSearch} />}
      {activeSemanticRun
        ? <SemanticMemoryResults agentId={agentId} run={activeSemanticRun} />
        : <MemoryList key={search} agentId={agentId} search={search} />}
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

type SemanticMemorySearchProps = MemoryBankProps & {
  busy: boolean
  onRunChange: (run: SemanticRun) => void
}

function SemanticMemorySearch({
  agentId,
  busy,
  onRunChange,
}: SemanticMemorySearchProps) {
  const search = useAction(api.actions.memories.searchByMeaning)
  const [input, setInput] = useState('')
  const mountedRef = useRef(false)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  async function submit(query: string) {
    if (!query || busy) return
    onRunChange({ status: 'searching' })
    try {
      const hits = await search({ agentId, query })
      if (mountedRef.current) onRunChange({ status: 'done', hits })
    } catch (reason) {
      if (!mountedRef.current) return
      onRunChange({
        status: 'error',
        message: errorMessage(reason) ?? 'Semantic search failed. Try again.',
      })
    }
  }

  return (
    <SearchInput
      className='shrink-0'
      aria-label='Semantic search'
      placeholder='Search by meaning…'
      searchLabel='Search by meaning'
      clearLabel='Clear semantic search'
      maxLength={MEMORY_TEXT_LIMIT}
      disabled={busy}
      value={input}
      onValueChange={(value) => {
        setInput(value)
        onRunChange(IDLE_RUN)
      }}
      onSearch={(query) => void submit(query)}
    />
  )
}

function SemanticMemoryResults({
  agentId,
  run,
}: MemoryBankProps & { run: ActiveSemanticRun }) {
  const records = useQuery(
    api.memories.semanticResults,
    run.status === 'done' ? { agentId, hits: run.hits } : 'skip',
  )

  return (
    <MemoryResults agentId={agentId} records={records}>
      {run.status === 'error'
        ? <p role='alert' className='text-destructive py-3 text-sm'>{run.message}</p>
        : !records?.length && (
          <MemoryStatus>
            {records ? 'No semantically similar memories.' : 'Searching by meaning…'}
          </MemoryStatus>
        )}
    </MemoryResults>
  )
}

const MemoryList = memo(function MemoryList({
  agentId,
  search,
}: MemoryBankProps & { search: string }) {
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
})

type MemoryResultsProps = MemoryBankProps & {
  records?: Doc<'agentMemories'>[]
  children?: ReactNode
}

function MemoryResults({ agentId, records, children }: MemoryResultsProps) {
  return (
    <div className='min-h-0 flex-1 overflow-y-auto overscroll-contain'>
      {!!records?.length && (
        <ul aria-label='Saved memories'>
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
