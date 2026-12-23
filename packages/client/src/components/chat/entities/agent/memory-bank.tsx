import { RippleButton, SearchInput } from '@/components/ui'
import { SegmentedSwitch } from '@/components/ui/segmented-switch'
import { useDebouncedCallback } from '@/hooks/debounce'
import { api } from '@cv/convex/_generated/api'
import type { Id } from '@cv/convex/_generated/dataModel'
import { MEMORY_PAGE_SIZE, MEMORY_TEXT_LIMIT } from '@cv/core/memory-model'
import { errorMessage } from '@cv/core/utils/errors'
import { usePaginatedQuery, useQuery } from 'convex-helpers/react/cache/hooks'
import { useAction } from 'convex/react'
import { memo, type ReactNode, useEffect, useRef, useState } from 'react'
import { type Control, useController } from 'react-hook-form'

import type { AgentFormValues } from './agent-form'
import { addMemory, type MemoryDraft, type MemoryItem, memoryItems, stageMemory } from './memory-draft'
import { MemoryRow, NewMemory } from './memory-editor'

type MemoryBankProps = {
  agentId: Id<'agents'>
  generation?: string
  control: Control<AgentFormValues>
}

type MemoryListProps = {
  agentId: Id<'agents'>
  draft: {
    value: MemoryDraft
    onChange: (changes: MemoryDraft) => void
  }
}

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

export function MemoryBank({ agentId, generation, control }: MemoryBankProps) {
  const { field } = useController({ control, name: 'memoryChanges' })
  return (
    <div className='flex min-h-0 flex-1 flex-col gap-3 p-4'>
      <NewMemory onAdd={text => field.onChange(addMemory(field.value, text))} />
      <MemorySearch
        key={generation ?? 'off'}
        agentId={agentId}
        ready={!!generation}
        draft={field}
      />
    </div>
  )
}

function MemorySearch({ ready, ...list }: MemoryListProps & { ready: boolean }) {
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
    <>
      <SegmentedSwitch
        value={mode}
        disabled={!ready}
        options={searchModes}
        onChange={selectMode}
        aria-label='Memory search mode'
        className='self-start'
      />
      {mode === 'semantic'
        ? (
          <SemanticMemorySearch
            agentId={list.agentId}
            busy={semanticRun.status === 'searching'}
            onRunChange={setSemanticRun}
          />
        )
        : <KeywordMemorySearch onSearch={setSearch} />}
      {activeSemanticRun
        ? <SemanticMemoryResults {...list} run={activeSemanticRun} />
        : <MemoryList key={search} {...list} search={search} />}
    </>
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
      onKeyDown={event => {
        if (event.key === 'Enter') event.preventDefault()
      }}
    />
  )
}

type SemanticMemorySearchProps = {
  agentId: Id<'agents'>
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
  draft,
}: MemoryListProps & { run: ActiveSemanticRun }) {
  const records = useQuery(
    api.memories.semanticResults,
    run.status === 'done' ? { agentId, hits: run.hits } : 'skip',
  )

  const items = memoryItems(records ?? [], draft.value)
  return (
    <MemoryResults draft={draft} items={items}>
      {run.status === 'error'
        ? <p role='alert' className='text-destructive py-3 text-sm'>{run.message}</p>
        : !items.length && (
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
  draft,
}: MemoryListProps & { search: string }) {
  const { results, status, loadMore } = usePaginatedQuery(
    api.memories.list,
    { agentId, search },
    { initialNumItems: MEMORY_PAGE_SIZE },
  )

  const items = memoryItems(results, draft.value, search)
  const more = status === 'CanLoadMore' || status === 'LoadingMore'
  return (
    <MemoryResults draft={draft} items={items}>
      {!items.length && !more && (
        <MemoryStatus>
          {status === 'LoadingFirstPage'
            ? 'Loading memories…'
            : search
            ? 'No matching memories.'
            : 'No memories yet.'}
        </MemoryStatus>
      )}
      {more && (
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

type MemoryResultsProps = {
  draft: MemoryListProps['draft']
  items: MemoryItem[]
  children?: ReactNode
}

function MemoryResults({ draft, items, children }: MemoryResultsProps) {
  function change(item: MemoryItem, text: string | null) {
    draft.onChange(stageMemory(draft.value, item, text))
  }

  return (
    <div className='min-h-0 flex-1 overflow-y-auto overscroll-contain'>
      {!!items.length && (
        <ul aria-label='Memories'>
          {items.map(item => <MemoryRow key={item.key} item={item} onChange={change} />)}
        </ul>
      )}
      {children}
    </div>
  )
}

function MemoryStatus({ children }: { children: ReactNode }) {
  return <p role='status' className='text-muted-foreground py-3 text-sm'>{children}</p>
}
