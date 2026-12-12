import { newAgentFormValues } from '@/components/chat/entities/agent/agent-form'
import {
  getCreatedAgentId,
  setEditingAgentId,
  startNewAgent,
} from '@/lib/chat/agent-editor-store'
import {
  type AgentSaveActions,
  type AgentSaveOptions,
  persistAgentSettings,
} from '@/lib/chat/agent-settings-save'
import type { Id } from '@cv/convex/_generated/dataModel'
import { afterEach, expect, mock, test } from 'bun:test'

const ID = 'created' as Id<'agents'>
const options: AgentSaveOptions = {
  agentId: null,
  newAgent: true,
  pendingAvatar: null,
  avatarCleared: false,
}

function actions(): AgentSaveActions {
  return {
    create: mock(async () => ID),
    update: mock(async () => {}),
    savePromptSets: mock(async () => {}),
    saveMemories: mock(async () => {}),
    uploadAvatar: mock(async () => {}),
    clearAvatar: mock(async () => {}),
  }
}

afterEach(() => setEditingAgentId('owner', null))

test('New stays local and Save submits all settings in one create', async () => {
  const backend = actions()
  const values = newAgentFormValues()
  values.categoryEdit = { action: 'createCategory', name: 'Work' }
  startNewAgent('owner')
  expect(backend.create).not.toHaveBeenCalled()

  expect(await persistAgentSettings('owner', values, options, backend)).toBe(ID)
  expect(backend.create).toHaveBeenCalledTimes(1)
  expect(backend.create).toHaveBeenCalledWith(
    expect.objectContaining({
      name: 'New agent',
      prompts: values.prompts,
      categoryEdit: values.categoryEdit,
    }),
  )
  expect(backend.update).not.toHaveBeenCalled()
  expect(backend.savePromptSets).not.toHaveBeenCalled()
})

test('a rejected create remains retryable without marking an agent as created', async () => {
  const backend = actions()
  backend.create = mock(async () => {
    throw new Error('Rejected')
  })
  startNewAgent('owner')
  await expect(
    persistAgentSettings('owner', newAgentFormValues(), options, backend),
  ).rejects.toThrow('Rejected')
  expect(getCreatedAgentId('owner')).toBeUndefined()
  backend.create = mock(async () => ID)
  expect(
    await persistAgentSettings('owner', newAgentFormValues(), options, backend),
  ).toBe(ID)
})

test('retry after avatar failure updates the created agent instead of duplicating it', async () => {
  const backend = actions()
  backend.uploadAvatar = mock(async () => {
    throw new Error('Upload failed')
  })
  const avatar = new File(['avatar'], 'avatar.png')
  const withAvatar = { ...options, pendingAvatar: avatar }
  startNewAgent('owner')

  await expect(
    persistAgentSettings('owner', newAgentFormValues(), withAvatar, backend),
  ).rejects.toThrow('Upload failed')
  expect(getCreatedAgentId('owner')).toBe(ID)
  backend.uploadAvatar = mock(async () => {})
  const edited = { ...newAgentFormValues(), name: 'Edited after failure' }
  expect(await persistAgentSettings('owner', edited, withAvatar, backend)).toBe(
    ID,
  )
  expect(backend.create).toHaveBeenCalledTimes(1)
  expect(backend.update).toHaveBeenCalledWith(
    expect.objectContaining({ agentId: ID, name: edited.name }),
  )
  expect(backend.savePromptSets).toHaveBeenCalledWith(
    ID,
    expect.objectContaining({ prompts: edited.prompts }),
  )
  expect(backend.uploadAvatar).toHaveBeenCalledWith(ID, avatar)
})

test('saving an existing agent preserves the update path', async () => {
  const backend = actions()
  await persistAgentSettings(
    'owner',
    newAgentFormValues(),
    { ...options, newAgent: false, agentId: ID },
    backend,
  )
  expect(backend.create).not.toHaveBeenCalled()
  expect(backend.update).toHaveBeenCalledTimes(1)
  expect(backend.savePromptSets).toHaveBeenCalledTimes(1)
  expect(backend.saveMemories).not.toHaveBeenCalled()
})

test('a memory-only save leaves the agent and prompts alone', async () => {
  const backend = actions()
  const defaults = newAgentFormValues()
  const existing = { ...options, newAgent: false, agentId: ID, defaults }
  const add = { kind: 'add', text: 'Tea' } as const
  const values = { ...defaults, memoryChanges: { local: add } }

  await persistAgentSettings('owner', values, existing, backend)
  expect(backend.update).not.toHaveBeenCalled()
  expect(backend.savePromptSets).not.toHaveBeenCalled()
  expect(backend.saveMemories).toHaveBeenCalledWith({ agentId: ID, changes: [add] })
})

test('a failed settings save leaves the memory batch ready to retry', async () => {
  const backend = actions()
  const defaults = newAgentFormValues()
  const existing = { ...options, newAgent: false, agentId: ID, defaults }
  const add = { kind: 'add', text: 'Tea' } as const
  const values = { ...defaults, name: 'Updated', memoryChanges: { local: add } }
  backend.savePromptSets = mock(async () => { throw new Error('Rejected') })

  await expect(persistAgentSettings('owner', values, existing, backend))
    .rejects.toThrow('Rejected')
  expect(backend.update).toHaveBeenCalledWith(expect.objectContaining({ name: 'Updated' }))
  expect(backend.saveMemories).not.toHaveBeenCalled()

  backend.savePromptSets = mock(async () => {})
  await persistAgentSettings('owner', values, existing, backend)
  expect(backend.saveMemories).toHaveBeenCalledTimes(1)
})
