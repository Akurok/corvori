import { expect, test } from 'bun:test'
import { mkdir, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { captureRequest } from '~/tests/helpers/provider-request'
import { skillRequests } from '~/tests/helpers/skill-requests'
import { createTempDirectory } from '~/tests/helpers/temp-directory'

type WireMessage = { role: string; content: unknown }

test.each([false, true])(
  'reservation and preparation announce the workspace once (personal folder: %s)',
  async (personalFolder) => {
    const root = await createTempDirectory('context-notes-')
    const fixture = skillRequests(root)
    fixture.agent.tools = fixture.agent.tools.filter(tool => tool !== 'shell')
    try {
      if (personalFolder) {
        fixture.agent.home = { path: '/fixture-personal-home', revision: 1 }
      }
      const directory = path.join(root, '.agents/skills/review')
      await mkdir(directory, { recursive: true })
      await writeFile(
        path.join(directory, 'SKILL.md'),
        '---\nname: review\ndescription: Review this project\n---\nReview instructions',
      )
      const first = (await fixture.nextTurn('List skills'))!
      const notes = fixture
        .rows('messages')
        .filter((row) => row.type === 'workspace')
      expect(notes).toHaveLength(1)
      expect(notes[0].extra).toMatchObject({
        anchorMessageId: first.output._id,
      })
      expect(String(first.stream.contextBoundaryMessageId)).toBe(
        fixture.rows('messages')[0]._id,
      )

      const initial = await captureRequest('openrouter', first)
      const messages = initial.messages as WireMessage[]
      expect(messages.map((item) => item.role)).toEqual([
        'system',
        'system',
        'system',
        'user',
      ])
      expect(JSON.stringify(messages[1].content)).toContain(
        'Linked source directories for \\"Repo\\"',
      )
      expect(JSON.stringify(messages[1].content)).toContain('workspace://')
      expect(JSON.stringify(messages[1].content)).toContain('session://')
      expect(JSON.stringify(messages[2].content)).toContain(
        'Review this project',
      )
      if (personalFolder) {
        expect(JSON.stringify(messages[1].content)).toContain(
          'Use `agent://` for long-term, cross-session storage.',
        )
      } else {
        expect(JSON.stringify(messages[1].content)).not.toContain('agent://')
      }
      expect((await fixture.repeat())!.messages).toEqual(first.messages)

      // A tool step replays the context before the same turn's assistant output.
      const content = fixture
        .rows('messageContents')
        .find((row) => row.messageId === first.output._id)!
      content.parts = [
        {
          type: 'tool-list_skills',
          toolCallId: 'call_1',
          state: 'output-available',
          input: {},
          output: { entries: [] },
        },
      ]
      const continuation = (await fixture.repeat())!
      const next = await captureRequest('openrouter', continuation)
      const continued = next.messages as WireMessage[]
      expect(continued.slice(0, messages.length)).toEqual(messages)
      expect(continued.slice(messages.length).map((item) => item.role)).toEqual(
        ['assistant', 'tool'],
      )

      await fixture.nextTurn()
      expect(
        fixture.rows('messages').filter((row) => row.type === 'workspace'),
      ).toHaveLength(1)
      expect(
        fixture.rows('messages').filter((row) => row.type === 'skills'),
      ).toHaveLength(1)
    } finally {
      fixture.restore()
      await rm(root, { recursive: true, force: true })
    }
  },
)

test('publishes the effective sandbox policy once and restores it after compaction', async () => {
  const root = await createTempDirectory('sandbox-policy-notes-')
  const fixture = skillRequests(root)
  const notes = () => fixture.rows('messages').filter(row => row.type === 'sandbox')
  const providerPolicy = async (
    step: NonNullable<Awaited<ReturnType<typeof fixture.repeat>>>,
  ) => {
    const request = await captureRequest('openrouter', step)
    return (request.messages as WireMessage[]).filter(message =>
      message.role === 'system'
      && /Network access is|Sandboxing is off/.test(
        JSON.stringify(message.content),
      )
    ).map(message => JSON.stringify(message.content))
  }
  try {
    fixture.agent.tools = ['shell']
    fixture.sandbox.availability = { status: 'available' }
    const settings = {
      _id: 'settings',
      ownerId: 'owner',
      allowSandboxNetworkAccess: false,
    }
    fixture.rows('settings').push(settings)
    const first = (await fixture.nextTurn('Run a command'))!
    expect(await providerPolicy(first)).toEqual([
      expect.stringContaining('Network access is restricted'),
    ])
    expect(notes()).toHaveLength(1)

    const row = fixture.rows('messageContents').find(row =>
      row.messageId === first.output._id
    )!
    row.parts = [1, 2].map(n => ({
      type: 'tool-shell',
      toolCallId: 'failed-' + n,
      state: 'output-available',
      input: { cmd: 'false' },
      output: {
        jobId: String(n),
        status: 'done',
        exitCode: 1,
        sandboxed: true,
        text: '',
        term: '',
        termOffset: 0,
      },
    }))
    expect(await providerPolicy((await fixture.repeat())!)).toHaveLength(1)
    expect(notes()).toHaveLength(1)

    const state = fixture.rows('sessionState').find(row => row.sessionId === 'session')
    if (state) state.toolApprovals = { shell: ['npm install'], paths: [root] }
    else {
      fixture.rows('sessionState').push({
        _id: 'state',
        sessionId: 'session',
        toolApprovals: { shell: ['npm install'], paths: [root] },
      })
    }
    expect(await providerPolicy((await fixture.repeat())!)).toHaveLength(1)
    expect(notes()).toHaveLength(1)

    settings.allowSandboxNetworkAccess = true
    const allowed = await providerPolicy((await fixture.repeat())!)
    expect(allowed.at(-1)).toContain('Network access is enabled')
    expect(notes()).toHaveLength(2)

    settings.allowSandboxNetworkAccess = false
    const reversed = await providerPolicy((await fixture.repeat())!)
    expect(reversed.at(-1)).toContain('Network access is restricted')
    expect(notes()).toHaveLength(3)

    await fixture.nextTurn()
    expect(notes()).toHaveLength(3)
    await fixture.compact()
    const after = await providerPolicy((await fixture.nextTurn())!)
    expect(after).toHaveLength(1)
    expect(after[0]).toContain('Network access is restricted')
    expect(notes()).toHaveLength(4)

    fixture.agent.tools = ['read_file']
    expect(await providerPolicy((await fixture.nextTurn())!)).toEqual([])
    expect(notes()).toHaveLength(4)
    fixture.agent.tools = ['shell']
    fixture.sandbox.availability = { status: 'unsupported', detail: 'fixture system' }
    expect((await providerPolicy((await fixture.nextTurn())!)).at(-1)).toContain(
      'Sandboxing is off',
    )
    expect(notes()).toHaveLength(5)
  } finally {
    fixture.restore()
    await rm(root, { recursive: true, force: true })
  }
})
