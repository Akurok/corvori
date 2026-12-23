import { expect, test } from 'bun:test'
import { skillRequests } from '~/tests/helpers/skill-requests'
import { readyIndex } from './fixture'

test('a chat can write memory until embeddings are switched off mid-turn', async () => {
  const f = skillRequests(import.meta.dir)
  try {
    readyIndex(f)
    f.agent.tools = ['update_memory', 'search_memories']
    const turn = (await f.nextTurn())!
    const runtime = turn.toolRuntime!
    const change = { kind: 'add', text: 'I prefer tea' }
    const save = (toolCallId: string) =>
      turn.tools.update_memory.execute!({ change }, {
        messages: [],
        toolCallId,
        context: undefined,
      })

    await save('first')
    expect(f.rows('agentMemories')).toMatchObject([{ text: change.text }])
    await runtime.assertAccess('search_memories')

    await f.db.patch('config', { enabled: false })
    await expect(save('second')).rejects.toThrow('Tool is no longer enabled')
    await expect(runtime.assertAccess('search_memories')).rejects.toThrow(
      'Tool is no longer enabled',
    )
    expect(f.rows('agentMemories')).toHaveLength(1)
  } finally {
    f.restore()
  }
})
