import { AddFromLibrary } from '@/components/chat/prompts/add-from-library'
import { PromptList } from '@/components/chat/prompts/prompt-list'
import { useLibraryPrompts } from '@/hooks/chat'
import type { OrderedItem, Prompt, PromptItem } from '@/lib/chat'
import type { MergedPromptItem } from '@/lib/chat/prompts'
import { insertBeforeSystemBoundary, mergePrompts, newPrompt, upsertPrompt } from '@/lib/chat/prompts'
import { ensurePromptMarkers, promptItemKey } from '@cv/convex/model/prompt/markers'
import type { Control } from 'react-hook-form'
import { useController } from 'react-hook-form'

import { AGENT_PROMPT_MARKERS, type AgentFormValues } from './agent-form'

type AgentPromptListProps = {
  control: Control<AgentFormValues>
}

function toOrderedItem(m: MergedPromptItem): OrderedItem {
  const id = promptItemKey(m.item)
  if (m.isLibrary) return { kind: 'library', id }
  return { kind: 'own', id }
}

export function AgentPromptList({ control }: AgentPromptListProps) {
  const libraryPrompts = useLibraryPrompts()

  const { field: promptsField } = useController({ control, name: 'prompts' })
  const { field: orderField } = useController({ control, name: 'promptOrder' })

  // Display-only normalisation
  const prompts = ensurePromptMarkers(promptsField.value, AGENT_PROMPT_MARKERS)
  const promptOrder = orderField.value

  const mergeResult = mergePrompts(
    { prompts, promptOrder: promptOrder ?? undefined },
    libraryPrompts,
  )

  const referencedLibraryIds = new Set(
    (promptOrder ?? [])
      .filter((ref) => ref.kind === 'library')
      .map((ref) => ref.id),
  )
  const availableLibrary = libraryPrompts.filter(
    (p) => !referencedLibraryIds.has(p.id),
  )

  function handleReorder(order: OrderedItem[]) {
    orderField.onChange(order)
  }

  function handleAddItem(item: PromptItem) {
    promptsField.onChange(insertBeforeSystemBoundary(prompts, item))
    if (promptOrder) addToOrder({ kind: 'own', id: promptItemKey(item) })
  }

  function addToOrder(item: OrderedItem) {
    const order = mergeResult.items.map(toOrderedItem)
    orderField.onChange(insertBeforeSystemBoundary(order, item))
  }

  function handleAdd() {
    handleAddItem(newPrompt())
  }

  function handlePaste(data: Omit<Prompt, 'id'>) {
    handleAddItem(newPrompt(data))
  }

  function handleAddLibrary(id: string) {
    addToOrder({ kind: 'library', id })
  }

  function handleEdit(key: string, data: Partial<Prompt>) {
    const isNew = !prompts.some((p) => promptItemKey(p) === key)
    if (isNew) {
      handleAddItem(newPrompt({ ...data, id: key }))
      return
    }
    promptsField.onChange(upsertPrompt(prompts, key, data))
  }

  function handleDelete(key: string) {
    promptsField.onChange(prompts.filter((p) => promptItemKey(p) !== key))
    if (promptOrder) {
      orderField.onChange(promptOrder.filter((ref) => ref.id !== key))
    }
  }

  return (
    <PromptList
      items={mergeResult.items}
      onReorder={handleReorder}
      onAdd={handleAdd}
      onPaste={handlePaste}
      onEdit={handleEdit}
      onDelete={handleDelete}
      extraButtons={libraryPrompts.length > 0 && (
        <AddFromLibrary
          items={availableLibrary}
          onSelect={handleAddLibrary}
        />
      )}
    />
  )
}
