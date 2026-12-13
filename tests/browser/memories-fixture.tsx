import { DraftRestoreDialog } from '@/components/chat/draft-restore-dialog'
import { type AgentFormValues, EMPTY_AGENT_FORM } from '@/components/chat/entities/agent/agent-form'
import { AgentSettings } from '@/components/chat/entities/agent/agent-settings'
import { MemorySettings } from '@/components/chat/entities/agent/memory-settings'
import { setEditingAgentId } from '@/lib/chat/agent-editor-store'
import type { MemoryChange } from '@cv/convex/validators/memories'
import { ConvexQueryCacheProvider } from 'convex-helpers/react/cache'
import { ConvexProviderWithAuth, type ConvexReactClient } from 'convex/react'
import { type FunctionReference, getFunctionName } from 'convex/server'
import { useForm } from 'react-hook-form'

const params = new URLSearchParams(location.search)
const listeners = new Set<() => void>()
let state: Record<string, unknown> = { installed: [], active: null }
if (params.has('ready')) {
  state = {
    active: { model: 'harrier', generation: 'first' },
    installed: ['harrier', 'granite'],
    selected: 'harrier',
  }
}
const profile = { role: params.has('member') ? 'user' : 'admin' }

const agent = {
  _id: 'agent',
  name: 'Test agent',
  tools: ['search_memories', 'update_memory'],
}
const agents = [agent]
const empty: never[] = []
const withEditor = params.has('view') && params.get('fixture') === 'memories'
if (withEditor) setEditingAgentId('owner', agent._id)

let page = {
  page: [
    { _id: 'one', text: 'Tea', revision: 1 },
    { _id: 'two', text: 'Cycling', revision: 3 },
  ],
  isDone: true,
  continueCursor: '',
}

function saveMemories(changes: MemoryChange[]) {
  const rows = [...page.page]
  for (const change of changes) {
    if (change.kind === 'add') {
      rows.unshift({ _id: 'new', text: change.text, revision: 1 })
      continue
    }
    const index = rows.findIndex(row => row._id === change.id)
    if (change.kind === 'delete') rows.splice(index, 1)
    else {
      rows[index] = { ...rows[index], text: change.text, revision: change.revision + 1 }
    }
  }
  page = { ...page, page: rows }
  updateState({})
}

function updateState(patch: Record<string, unknown>) {
  state = { ...state, ...patch }
  for (const update of listeners) update()
}

window.addEventListener('finish-embedding-setup', () => {
  const operation = state.operation as { model: string } | undefined
  if (!operation) return
  const { model } = operation
  updateState({ active: { model }, selected: model, operation: undefined })
})

const auth = {
  isLoading: false,
  isAuthenticated: true,
  fetchAccessToken: async () => 'fixture-token',
}

const client = {
  setAuth(_token: unknown, onAuthChange: (authenticated: boolean) => void) {
    onAuthChange(true)
  },
  clearAuth() {},
  watchQuery(reference: FunctionReference<'query'>) {
    const name = getFunctionName(reference)
    return {
      onUpdate: (cb: () => void) => {
        listeners.add(cb)
        return () => listeners.delete(cb)
      },
      localQueryResult: () => {
        if (name === 'agents:get') return agent
        if (name === 'agents:list') return agents
        if (name === 'prompts:list' || name === 'reminders:list') return empty
        if (name === 'memories:list') return page
        if (name === 'memories:semanticResults') return page.page
        if (name === 'users:getProfile') return profile
        if (name === 'memories:model') return state
        if (name === 'memories:count') return 9
      },
      localQueryLogs: () => [],
      journal: () => undefined,
    }
  },
  async action() {
    return ['vector']
  },
  async mutation(
    reference: FunctionReference<'mutation'>,
    args: { model: string; changes: MemoryChange[] },
  ) {
    const name = getFunctionName(reference)
    if (withEditor) {
      const writes = JSON.parse(sessionStorage.getItem('writes') ?? '[]')
      writes.push({ name, args })
      sessionStorage.setItem('writes', JSON.stringify(writes))
    }
    switch (name) {
      case 'memories:applyChanges':
        saveMemories(args.changes)
        break
      case 'memories:start':
        updateState({
          operation: { id: 'job', model: args.model, phase: 'install', bytes: 1000 },
        })
        break
      case 'memories:disable':
        updateState({ active: null })
        break
      case 'memories:cancel':
        updateState({ operation: undefined })
        break
    }
  },
} as unknown as ConvexReactClient

export function MemoriesFixture() {
  const { control } = useForm<AgentFormValues>({ defaultValues: EMPTY_AGENT_FORM })
  return (
    <ConvexProviderWithAuth client={client} useAuth={() => auth}>
      {withEditor
        ? (
          <ConvexQueryCacheProvider>
            <AgentSettings />
            <DraftRestoreDialog />
          </ConvexQueryCacheProvider>
        )
        : (
          <main className='mx-auto flex h-dvh max-w-xl flex-col'>
            <MemorySettings control={control} searchMemoriesEnabled updateMemoryEnabled />
          </main>
        )}
    </ConvexProviderWithAuth>
  )
}
