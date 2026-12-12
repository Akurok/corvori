import type { UIMessage } from 'ai'

export function memoryToolParts(): UIMessage['parts'] {
  const id = 'private-memory-id'
  const first = 'Prefers green tea in the morning.'
  const second = 'Prefers black tea in the morning.'
  const added = {
    type: 'tool-update_memory',
    toolCallId: 'add',
    state: 'output-available',
    input: { change: { kind: 'add', text: first } },
    output: id,
  } as const
  const search = {
    type: 'tool-search_memories',
    state: 'output-available',
    input: { query: 'Morning drinks' },
  } as const

  return [
    added,
    {
      ...added,
      toolCallId: 'edit',
      input: { change: { kind: 'edit', id, revision: 1, text: second } },
      ...{ previousMemoryText: first },
    },
    {
      ...added,
      toolCallId: 'delete',
      input: { change: { kind: 'delete', id, revision: 2 } },
      ...{ previousMemoryText: second },
    },
    {
      ...search,
      toolCallId: 'stored-search',
      output: { truncated: true, count: 2 },
      ...{ outputRef: 'stored-search-output' },
    },
    {
      ...search,
      toolCallId: 'one',
      output: [{ id, text: second, revision: 2 }],
    },
    {
      ...search,
      toolCallId: 'empty',
      input: { query: 'Weekend plans' },
      output: [],
    },
    {
      type: 'tool-update_memory',
      toolCallId: 'failed',
      state: 'output-error',
      input: { change: { kind: 'add', text: 'Avoids coffee.' } },
      errorText: 'Agent memory access is disabled',
    },
    {
      type: 'tool-search_memories',
      toolCallId: 'running',
      state: 'input-available',
      input: { query: 'Favourite foods' },
    },
    { type: 'text', text: 'Checking memories.' },
  ]
}
