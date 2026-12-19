import type { ProviderFormValues } from '@/components/chat/entities/user/settings-schema'
import type { UpdateAgentArgs } from '@cv/convex/validators/agents'
import type { SaveProvidersArgs } from '@cv/convex/validators/providers'
import type { CategoryEdit, CategoryKind, ItemEdit, PickerItem, PickerOrganization } from '@cv/convex/validators/userCategories'
import { modelReference } from '@cv/core/model-reference'
import type { ReasoningTier } from '@cv/core/types'
import type { OptimisticLocalStore, OptimisticUpdate } from 'convex/browser'
import type { ConvexReactClient } from 'convex/react'
import { type FunctionReference, getFunctionName } from 'convex/server'
import { convexToJson, jsonToConvex, type Value } from 'convex/values'

const listeners = new Set<() => void>()
const cache = new Map<string, unknown>()
const params = new URLSearchParams(location.search)
const agentOverrides = params.has('agentOverrides')
const modelId = (id: string) => modelReference('personal', id)
const agents = [
  {
    _id: 'locked',
    ownerId: 'owner',
    name: 'Pinned agent',
    modelOverride: { modelId: modelId('binary'), reasoningEffort: 'none' },
  },
  {
    _id: 'model-only',
    ownerId: 'owner',
    name: 'Model only agent',
    modelOverride: { modelId: modelId('tiered') },
  },
  { _id: 'inherited', ownerId: 'owner', name: 'Inherited agent' },
]
const organization: Record<CategoryKind, PickerOrganization> = {
  agent: { categories: [], items: [] },
  model: { categories: [], items: [] },
}
let categoriesHeld = params.has('holdPickerCategories')
if (categoriesHeld) {
  organization.agent.categories.push({ id: 'coding', name: 'Coding' })
  organization.agent.items.push({ ref: 'inherited', categoryId: 'coding' })
  organization.model.items.push({ ref: modelId('tiered'), pinnedAt: 1 })
  window.addEventListener('release-picker-categories', () => {
    categoriesHeld = false
    update()
  }, { once: true })
}
const settings: Record<string, unknown> = agentOverrides
  ? {
    recentAgentId: 'locked',
    recentModel: modelId('same'),
    recentReasoning: 'low',
  }
  : {}
if (params.has('rejectAgentSelection')) settings.recentAgentId = 'inherited'
const pickerSession: {
  _id: string
  activeAgentId?: string
  model: { id: string }
  reasoningEffort: string
} = {
  _id: 'picker-session',
  activeAgentId: 'inherited',
  model: { id: modelId('tiered') },
  reasoningEffort: 'low',
}
const pickerSessionAgents = new Set(['inherited'])
type FixtureMutationOptions = {
  optimisticUpdate?: OptimisticUpdate<Record<string, Value>>
}
const optimisticEffortSaves = new Set<() => void>()
type Row = ProviderFormValues & {
  _id: string
  ownerId: string
  identityKey?: string
}
let rows: Row[] = [
  {
    _id: 'personal',
    connectionId: 'personal',
    ownerId: 'owner',
    id: 'openai',
    name: 'Personal API',
    auth: 'apiKey',
    hasKey: true,
    enabled: true,
    configRevision: 0,
    models: [
      { id: 'same', label: 'Same model' },
      ...(agentOverrides
        ? [
          {
            id: 'binary',
            label: 'Binary model',
            reasoning: { type: 'binary' as const, parameter: 'thinking' },
          },
          {
            id: 'tiered',
            label: 'Tiered model',
            reasoning: {
              type: 'effort' as const,
              efforts: [
                'low',
                'medium',
                'high',
                'xhigh',
                'max',
              ] satisfies ReasoningTier[],
            },
          },
        ]
        : []),
    ],
  },
]
if (params.has('longPickerCatalog')) {
  rows.push({
    ...rows[0]!,
    _id: 'router',
    connectionId: 'router',
    id: 'openrouter',
    name: 'OpenRouter',
    models: [
      ...Array.from({ length: 32 }, (_, index) => ({ id: `test-${index}` })),
      { id: 'nvidia/nemotron-3-ultra', label: 'Nemotron 3 Ultra' },
      { id: 'google/gemma-4', label: 'Gemma 4' },
      { id: 'google/gemini-3.1-pro', label: 'Gemini 3.1 Pro' },
      { id: 'z-ai/glm-5.1', label: 'GLM-5.1' },
      { id: 'minimax/minimax-m2.7', label: 'MiniMax M2.7' },
      { id: 'anthropic/claude-sonnet-4', label: 'Claude Sonnet 4' },
    ],
  })
  settings.recentAgentId = 'inherited'
  settings.recentModel = modelReference('router', 'anthropic/claude-sonnet-4')
}
let failure = false
let connected = false
const models = [
  { id: 'same', label: 'Same model' },
  { id: 'new', label: 'New discovered model', contextWindow: 100000 },
]
if (params.has('discoverySearch')) {
  models.push(
    { id: 'anthropic/claude-sonnet-4-5', label: 'Claude Sonnet 4.5' },
    { id: 'anthropic/claude-sonnet-4-6', label: 'Claude Sonnet 4.6' },
  )
}
function update() {
  cache.clear()
  for (const apply of optimisticEffortSaves) apply()
  for (const listener of listeners) listener()
}
function query(name: string, args: Record<string, unknown>) {
  if (name === 'settings:get') return { ...settings }
  if (name === 'settings:getUserCategories') {
    return categoriesHeld ? undefined : structuredClone(organization)
  }
  if (name === 'sessions:get') {
    return args.sessionId === pickerSession._id ? { ...pickerSession } : null
  }
  if (name === 'sessionAgents:list') {
    return agents.filter((agent) => pickerSessionAgents.has(agent._id))
  }
  if (name === 'agents:list') return agentOverrides ? agents : []
  if (name === 'agents:get') {
    return agents.find((agent) => agent._id === args.agentId) ?? null
  }
  if (name === 'providers:list') return rows
  if (name === 'providers:get') {
    return rows.find((row) => row._id === args.providerId)
  }
  if (name === 'providers:catalog' || name === 'providers:previewCatalog') {
    return {
      models,
      refreshedAt: 1,
      error: failure ? 'Provider unavailable' : undefined,
    }
  }
  if (name === 'models:list') {
    return {
      models: rows.flatMap((row) =>
        row.enabled
          ? row.models.map((model) => ({
            ...model,
            label: model.label ?? model.discovered?.label,
            id: modelReference(row._id, model.id),
            connectionId: row._id,
            connectionName: row.name,
          }))
          : []
      ),
    }
  }
  return null
}
export function failProviderDiscovery() {
  failure = true
  update()
}
function create(args: Record<string, unknown>) {
  const id = `connection-${rows.length}`
  const { apiKey, key, clientId, ...fields } = args
  rows.push({
    ...fields,
    id: key,
    name: fields.name || 'OpenAI',
    identityKey: clientId,
    hasKey: !!apiKey,
    _id: id,
    connectionId: id,
    ownerId: 'owner',
    configRevision: 0,
  } as Row)
  return id
}
function editCategory(kind: CategoryKind, edit: CategoryEdit) {
  const { categories, items } = organization[kind]
  if (edit.action === 'create') {
    const category = { id: crypto.randomUUID(), name: edit.name.trim() }
    categories.push(category)
    return category.id
  } else if (edit.action === 'rename') {
    const category = categories.find((category) => category.id === edit.id)
    if (category) category.name = edit.name
  } else {
    organization[kind].categories = categories.filter((category) =>
      category.id !== edit.id
    )
    for (const item of items) {
      if (item.categoryId === edit.id) delete item.categoryId
    }
  }
}

function editItem(identity: PickerItem, edit: ItemEdit) {
  const { items } = organization[identity.kind]
  let item = items.find((item) => item.ref === identity.ref)
  if (!item) {
    item = { ref: identity.ref }
    items.push(item)
  }
  if (edit.action === 'assign') item.categoryId = edit.categoryId ?? undefined
  else if (edit.action === 'createCategory') {
    item.categoryId = editCategory(identity.kind, { action: 'create', name: edit.name })
  } else item.pinnedAt = edit.pinned ? Date.now() : undefined
}

function cachedQuery(reference: FunctionReference<'query'>, args: Record<string, Value>) {
  const name = getFunctionName(reference)
  const key = name + JSON.stringify(args)
  if (!cache.has(key)) cache.set(key, query(name, args))
  return cache.get(key)
}

const optimisticStore = {
  getQuery: cachedQuery,
  getAllQueries: () => [],
  setQuery(
    reference: FunctionReference<'query'>,
    args: Record<string, Value>,
    value: unknown,
  ) {
    cache.set(getFunctionName(reference) + JSON.stringify(args), value)
  },
} as OptimisticLocalStore

async function saveSessionEffort(
  args: Record<string, Value>,
  options?: FixtureMutationOptions,
) {
  const apply = () => options?.optimisticUpdate?.(optimisticStore, args)
  optimisticEffortSaves.add(apply)
  update()
  try {
    if (params.has('rejectEffortSave')) {
      await new Promise<void>((resolve) =>
        window.addEventListener('reject-effort-save', () => resolve(), { once: true })
      )
      throw new Error('Fixture effort save rejected')
    }
    pickerSession.reasoningEffort = String(args.reasoningEffort)
    settings.recentReasoning = args.reasoningEffort
  } finally {
    optimisticEffortSaves.delete(apply)
    update()
  }
}

export const providerConnectionsClient = {
  watchQuery(
    reference: FunctionReference<'query'>,
    args: Record<string, Value> = {},
  ) {
    return {
      onUpdate(callback: () => void) {
        if (getFunctionName(reference) === 'settings:getUserCategories') {
          document.documentElement.dataset.pickerCategoriesSubscribed = 'true'
        }
        listeners.add(callback)
        return () => listeners.delete(callback)
      },
      localQueryResult() {
        return cachedQuery(reference, args)
      },
      localQueryLogs: () => [],
      journal: () => undefined,
    }
  },
  async mutation(
    reference: FunctionReference<'mutation'>,
    input: Record<string, Value>,
    options?: FixtureMutationOptions,
  ) {
    const args = jsonToConvex(convexToJson(input)) as typeof input
    const name = getFunctionName(reference)
    if (name === 'sessions:setReasoningEffort') {
      return saveSessionEffort(args, options)
    }
    if (name === 'agents:select') {
      if (params.has('rejectAgentSelection')) {
        document.documentElement.dataset.pickerSelectionPending = 'true'
        await new Promise<void>((resolve) =>
          window.addEventListener('reject-agent-selection', () => resolve(), {
            once: true,
          })
        )
        throw new Error('Fixture agent selection rejected')
      }
      settings.recentAgentId = args.agentId
      update()
      return
    }
    if (name === 'sessionAgents:link') {
      pickerSessionAgents.add(String(args.agentId))
      update()
      return
    }
    if (name === 'sessionAgents:activate') {
      const id = String(args.agentId)
      pickerSession.activeAgentId = pickerSession.activeAgentId === id ? undefined : id
      update()
      return
    }
    if (name === 'agents:update') {
      const { agentId, categoryEdit } = args as UpdateAgentArgs
      if (categoryEdit) editItem({ kind: 'agent', ref: agentId }, categoryEdit)
      update()
      return
    }
    if (name === 'settings:editUserCategory') {
      editCategory(args.kind as CategoryKind, args.edit as CategoryEdit)
      update()
      return
    }
    if (name === 'settings:editUserCategoryItem') {
      editItem(args.item as PickerItem, args.edit as ItemEdit)
      update()
      return
    }
    if (name === 'settings:update') {
      Object.assign(settings, args.patch)
      update()
      return
    }
    if (name === 'settings:remove') {
      delete settings[args.key as string]
      update()
      return
    }
    if (
      name === 'prompts:replaceScope'
      || name === 'reminders:replaceScope'
      || name === 'mcp:replaceAll'
    ) {
      return
    }
    if (name === 'providers:ensureConnection') {
      const existing = rows.find((row) => row.identityKey === args.clientId)
      const id = existing?._id ?? create({ ...args, enabled: false, models: [] })
      update()
      return id
    }
    if (name === 'providers:save') {
      const removed = args.removed as { providerId: string }[]
      rows = rows.filter(
        (row) => !removed.some((item) => item.providerId === row._id),
      )
      const result = (args.connections as SaveProvidersArgs['connections']).map(
        ({ modelCategoryEdits, ...input }) => {
          const id = (input.providerId as string) || create(input)
          rows = rows.map((row) =>
            row._id === id
              ? ({
                ...row,
                ...input,
                id: input.key,
                configRevision: (row.configRevision ?? 0) + 1,
              } as Row)
              : row
          )
          for (const { modelId, edit } of modelCategoryEdits ?? []) {
            editItem({ kind: 'model', ref: modelReference(id, modelId) }, edit)
          }
          return {
            clientId: input.clientId,
            providerId: id,
            configRevision: rows.find((row) => row._id === id)!.configRevision,
          }
        },
      )
      update()
      return result
    }
    throw new Error(`Unexpected fixture mutation: ${name}`)
  },
  async action(reference: FunctionReference<'action'>) {
    const name = getFunctionName(reference)
    if (name.endsWith(':discover')) {
      return {
        attemptId: 'manual',
        error: failure ? 'Model discovery failed.' : undefined,
      }
    }
    if (name.endsWith(':preview')) return { previewId: 'preview', models }
    if (name.endsWith(':status')) {
      return {
        status: connected ? 'connected' : 'disconnected',
        planEnabled: connected,
        email: 'fixture@example.test',
      }
    }
    if (name.endsWith(':signIn')) {
      connected = true
      return { url: 'about:blank', expiresAt: Date.now() + 300000 }
    }
    if (name.endsWith(':disconnect')) {
      connected = false
      return { revoked: true }
    }
    throw new Error(`Unexpected fixture action: ${name}`)
  },
} as unknown as ConvexReactClient
