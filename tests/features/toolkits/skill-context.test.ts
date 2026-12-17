import type { Doc, Id } from '@cv/convex/_generated/dataModel'
import { prepareSkillContext } from '@cv/convex/model/skills/context'
import { availableToolkits } from '@cv/convex/model/toolkits/access'
import { configureComponent } from '@cv/convex/model/toolkits/components'
import { publish } from '@cv/convex/model/toolkits/publication'
import { select } from '@cv/convex/model/toolkits/selection'
import { settings } from '@cv/convex/model/toolkits/settings'
import {
  toolkitSkillFingerprint,
  withCurrentSkillContext,
} from '@cv/convex/model/toolkits/skillContext'
import { inspectToolkit } from '@cv/sidecar/toolkits/manifest'
import { type ToolSet, asSchema } from 'ai'
import { expect, spyOn, test } from 'bun:test'
import { mkdir, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { skillRequests } from '~/tests/helpers/skill-requests'
import { skillsDatabase } from '~/tests/helpers/skills-db'
import { createTempDirectory } from '~/tests/helpers/temp-directory'

async function toolDefinitions(tools: ToolSet) {
  return Promise.all(
    Object.entries(tools).map(async ([name, tool]) => ({
      name,
      description: tool.description,
      inputSchema: await asSchema(tool.inputSchema).jsonSchema,
    })),
  )
}

async function fixture() {
  const f = skillsDatabase()
  await f.db.insert('users', { _id: 'owner', subject: 'owner', role: 'admin' })
  const toolkitId = await publish(f.ctx, {
    subject: 'owner',
    root: '/kit',
    revision: 'a',
    manifest: '{}',
    connections: [],
  })
  const agentId = (await f.db.insert('agents', {
    ownerId: 'owner',
    name: 'Agent',
    toolkitIds: [toolkitId],
  })) as Id<'agents'>
  async function stream(parent?: {
    sessionId: Id<'sessions'>
    agentId: Id<'agents'>
  }) {
    const sessionId = (await f.db.insert('sessions', {
      ownerId: 'owner',
      parent,
    })) as Id<'sessions'>
    await f.db.insert('userSessions', { sessionId, userId: 'owner' })
    const streamId = (await f.db.insert('streams', {
      agentId,
      sessionId,
      invokedBy: 'owner',
      generation: 1,
      command: { kind: 'invoke' },
      state: { phase: 'streaming', processingMessageId: 'output' },
      skillContextPrepared: true,
      skillToolkitFingerprint: await toolkitSkillFingerprint(
        await availableToolkits(f.ctx, agentId, sessionId),
      ),
    })) as Id<'streams'>
    return { streamId, sessionId, agentId }
  }
  const current = async (id: Id<'streams'>) => {
    const row = (await f.db.get(id)) as Doc<'streams'>
    return withCurrentSkillContext(
      row,
      await availableToolkits(f.ctx, row.agentId, row.sessionId),
    )
  }
  return { ...f, toolkitId, agentId, stream, current }
}

test('agent changes refresh affected executions and children without scanning history', async () => {
  const f = await fixture()
  const affected = await f.stream()
  const child = await f.stream({
    sessionId: affected.sessionId,
    agentId: f.agentId,
  })
  const unrelated = await f.stream()
  const otherAgent = await f.db.insert('agents', {
    ownerId: 'owner',
    name: 'Other',
    toolkitIds: [f.toolkitId],
  })
  await f.db.patch(unrelated.streamId, { agentId: otherAgent })
  const stopping = await f.stream()
  await f.db.patch(stopping.streamId, { state: { phase: 'stopping' } })
  for (let i = 0; i < 2000; i++) {
    await f.db.insert('messages', {
      sessionId: unrelated.sessionId,
      status: 'done',
      content: 'History',
    })
    await f.db.insert('streams', {
      agentId: f.agentId,
      sessionId: `history-${i}`,
      state: { phase: 'stopping' },
      skillContextPrepared: true,
    })
  }
  const before = structuredClone(f.rows('streams'))
  const query = spyOn(f.db, 'query')
  await select(f.ctx, {
    toolkitId: f.toolkitId,
    agentId: affected.agentId,
    enabled: false,
  })
  expect(query.mock.calls.some(([table]) => table === 'streams')).toBe(false)
  expect(f.rows('streams')).toEqual(before)
  expect((await f.current(affected.streamId)).skillContextPrepared).toBe(false)
  expect((await f.current(child.streamId)).skillContextPrepared).toBe(false)
  expect((await f.current(unrelated.streamId)).skillContextPrepared).toBe(true)
  expect(f.rows('messages')).toHaveLength(2000)
  query.mockRestore()
})

test('skill fingerprints respect skill and agent selections and ignore MCP-only edits', async () => {
  const f = await fixture()
  const a = await f.stream()
  const b = await f.stream()
  await select(f.ctx, {
    toolkitId: f.toolkitId,
    agentId: f.agentId,
    enabled: false,
  })
  expect((await f.current(a.streamId)).skillContextPrepared).toBe(false)
  expect((await f.current(b.streamId)).skillContextPrepared).toBe(false)
  await select(f.ctx, {
    toolkitId: f.toolkitId,
    agentId: f.agentId,
    enabled: true,
  })
  expect((await f.current(a.streamId)).skillContextPrepared).toBe(true)
  expect((await f.current(b.streamId)).skillContextPrepared).toBe(true)
  const serverId = (await f.db.insert('mcpServers', {
    ownerId: 'owner',
    toolkitId: f.toolkitId,
    key: 'component',
    enabled: true,
  })) as Id<'mcpServers'>
  await configureComponent(f.ctx, { serverId, enabled: false })
  expect((await f.current(b.streamId)).skillContextPrepared).toBe(true)
  await settings(f.ctx, {
    toolkitId: f.toolkitId,
    disabledSkills: ['review'],
  })
  expect((await f.current(b.streamId)).skillContextPrepared).toBe(false)
  await settings(f.ctx, {
    toolkitId: f.toolkitId,
    disabledSkills: [],
    skillsEnabled: false,
  })
  expect((await f.current(b.streamId)).skillContextPrepared).toBe(false)
})

test('context preparation persists the exact catalog configuration and survives a concurrent change', async () => {
  const f = await fixture()
  const target = await f.stream()
  const oldFingerprint = (await f.db.get(target.streamId))!
    .skillToolkitFingerprint
  await settings(f.ctx, {
    toolkitId: f.toolkitId,
    disabledSkills: ['review'],
  })
  const toolkitFingerprint = await toolkitSkillFingerprint(
    await availableToolkits(f.ctx, f.agentId, target.sessionId),
  )
  const args = {
    streamId: target.streamId,
    generation: 1,
    fingerprint: 'catalog',
    toolkitFingerprint,
    content: 'Updated skills',
  }
  expect(toolkitFingerprint).not.toBe(oldFingerprint)
  expect(await prepareSkillContext(f.ctx, args)).toBe(true)
  expect((await f.current(target.streamId)).skillContextPrepared).toBe(true)
  expect((await f.db.get(target.streamId))?.skillToolkitFingerprint).toBe(
    toolkitFingerprint,
  )
  expect(f.rows('messages')).toHaveLength(1)
  await prepareSkillContext(f.ctx, args)
  expect(f.rows('messages')).toHaveLength(1)

  // A catalog read begun before a disable must not mark the new configuration prepared.
  await settings(f.ctx, {
    toolkitId: f.toolkitId,
    skillsEnabled: false,
  })
  await prepareSkillContext(f.ctx, {
    ...args,
    toolkitFingerprint: String(oldFingerprint),
  })
  expect((await f.current(target.streamId)).skillContextPrepared).toBe(false)
  await f.db.patch(target.streamId, { skillToolkitFingerprint: undefined })
  expect((await f.current(target.streamId)).skillContextPrepared).toBe(false)
})

test('provider preparation refreshes toolkit notes within a turn and preserves stored context', async () => {
  const root = await createTempDirectory('toolkit-context-')
  const f = skillRequests(root)
  try {
    await mkdir(path.join(root, '.agents/skills/review'), { recursive: true })
    await writeFile(path.join(root, '.agents/toolkit.json'),
      '{"name":"Toolkit"}')
    await writeFile(
      path.join(root, '.agents/skills/review/SKILL.md'),
      '---\nname: review\ndescription: Inspect evidence\n---\nInstructions',
    )
    await f.db.patch('owner', { subject: 'owner' })
    const snapshot = await inspectToolkit(root)
    const toolkitId = await publish(f.ctx, {
      subject: 'owner',
      root,
      revision: snapshot.revision,
      manifest: JSON.stringify(snapshot.manifest),
      connections: [],
    })
    f.folder.sources[0].discoverSkills = false
    const first = (await f.nextTurn())!
    const expectNote = (
      before: typeof first.messages,
      after: typeof first.messages,
      text: string,
    ) => {
      const priorContext = before.slice(0, -1)
      expect(after.slice(0, priorContext.length)).toEqual(priorContext)
      expect(after.at(-1)).toEqual(before.at(-1))
      expect(JSON.stringify(after.slice(priorContext.length, -1))).toContain(text)
    }
    const initialNotes = structuredClone(f.rows('messageContents'))
    const stream = f.rows('streams')[0]
    const input = {
      toolkitId,
      agentId: stream.agentId as Id<'agents'>,
      sessionId: stream.sessionId as Id<'sessions'>,
    }
    await select(f.ctx, { ...input, enabled: true })
    const second = (await f.repeat())!
    expect(second.systemPrompt).toBe(first.systemPrompt)
    expectNote(first.messages, second.messages, 'review@toolkit:toolkit')
    const notes = structuredClone(f.rows('messageContents'))
    expect(notes.slice(0, initialNotes.length)).toEqual(initialNotes)
    expect((await f.repeat())!.messages).toEqual(second.messages)
    expect(f.rows('messageContents')).toEqual(notes)
    await writeFile(
      path.join(root, '.agents/toolkit.json'),
      '{"name":"Updated toolkit"}',
    )
    const updated = await inspectToolkit(root)
    await publish(f.ctx, {
      subject: 'owner',
      toolkitId,
      root,
      previousRevision: snapshot.revision,
      revision: updated.revision,
      manifest: JSON.stringify(updated.manifest),
      connections: [],
    })
    const refreshed = (await f.repeat())!
    expect(refreshed.systemPrompt).toBe(second.systemPrompt)
    expect(await toolDefinitions(refreshed.tools)).toEqual(
      await toolDefinitions(second.tools),
    )
    expectNote(
      second.messages,
      refreshed.messages,
      'review@toolkit:updated toolkit',
    )
    expect(f.rows('messageContents').slice(0, notes.length)).toEqual(notes)
    const refreshedNotes = structuredClone(f.rows('messageContents'))
    await select(f.ctx, { ...input, enabled: false })
    const third = (await f.repeat())!
    expectNote(
      refreshed.messages,
      third.messages,
      'No skills are currently available',
    )
    expect(f.rows('messageContents').slice(0, refreshedNotes.length)).toEqual(
      refreshedNotes,
    )
  } finally {
    f.restore()
    await rm(root, { recursive: true, force: true })
  }
})
