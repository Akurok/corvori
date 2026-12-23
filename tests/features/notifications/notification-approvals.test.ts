import type { Doc } from '@cv/convex/_generated/dataModel'
import { exactShellKey } from '@cv/convex/lib/tool/shellHostApproval'
import { approveTool } from '@cv/convex/model/chat/approvals'
import { markRead, notifyQuestions, notifyToolApprovals } from '@cv/convex/model/notifications/records'
import { getPermissions } from '@cv/convex/model/session/sessionQueries'
import { revokeApproval } from '@cv/convex/model/session/sessionSettings'
import { getApprovals, getState } from '@cv/convex/model/session/state'
import { claimHostShell, executionApprovals } from '@cv/convex/model/tool/executionApprovals'
import { MAX_APPROVAL_PATTERNS } from '@cv/core/limits'
import * as ToolNames from '@cv/core/tool-names'
import { describe, expect, test } from 'bun:test'
import { fakeCtx } from '~/tests/setup/subagents'

const call = (toolCallId: string, type = 'tool-shell') => ({
  type,
  toolCallId,
  state: 'approval-requested',
  input: {
    cmd: 'git push origin main',
    desc: 'Push changes to the main branch',
  },
  approval: { id: `approval_${toolCallId}` },
})

function setup(child = false) {
  const session = { _id: 'root', ownerId: 'user_1', title: 'Release' }
  const target = child
    ? { ...session, _id: 'child', parent: { sessionId: 'root' } }
    : session
  const stream = {
    _id: 'stream',
    sessionId: target._id,
    agentId: 'agent',
    invokedBy: 'user_1',
    generation: 0,
    command: { kind: 'invoke' },
    leaseExpiresAt: Date.now() + 60_000,
    state: {
      phase: 'awaiting_approval',
      processingMessageId: 'message',
      processingContentId: 'content',
    },
  }
  const notification = {
    _id: 'notification',
    _creationTime: 1,
    recipientId: 'user_1',
    sessionId: 'root',
    actorName: 'Ada',
    kind: 'approval_required',
    status: 'unread',
    sessionTitle: 'Release',
    requestState: 'pending',
    attention: true,
    request: {
      streamId: 'stream',
      messageId: 'message',
      contentId: 'content',
      toolCallId: 'first',
    },
    approval: {
      streamId: 'stream',
      messageId: 'message',
      contentId: 'content',
      toolCallId: 'first',
      approvalId: 'approval_first',
    },
  } as Doc<'notifications'>
  const content = {
    _id: 'content',
    messageId: 'message',
    segmentIndex: 0,
    version: 1,
    parts: [call('first'), call('second')],
  }
  const state = { _id: 'session_state', sessionId: 'root', toolApprovals: {} }
  const fake = fakeCtx({
    docs: [
      session,
      ...(child ? [target] : []),
      stream,
      notification,
      content,
      { _id: 'message', selectedVersion: 1 },
      { _id: 'agent', ownerId: 'user_1', name: 'Ada', tools: ['shell'] },
      { _id: 'user_1', role: 'admin' },
      state,
    ],
    streamsBySession: { [target._id]: [stream] },
    membershipsBySession: {
      root: [
        { _id: 'membership', userId: 'user_1' },
        { _id: 'member_2', userId: 'user_2' },
      ],
    },
    sessionStates: [state],
  })
  return { ...fake, stream, notification, content, session, state }
}

async function hostRequest(
  command: string,
  child = false,
) {
  const fixture = setup(child)
  const shell = '/bin/bash'
  const exactKey = await exactShellKey(command, shell)
  for (const part of fixture.content.parts) {
    Object.assign(part, {
      input: { ...part.input, cmd: command, escalate: true },
      approvalHostReview: {
        shell,
        exactKey,
        key: 'fixture-review',
        cwd: '/workspace-a',
        workspace: '[]',
      },
    })
  }
  return { ...fixture, exactKey }
}

const firstApproval = {
  sessionId: 'root' as never,
  toolCallId: 'first',
  approvalId: 'approval_first',
}

const permanentDecision = {
  ...firstApproval,
  childSessionId: 'child' as never,
  approved: true,
  rememberAgent: {
    agentId: 'agent' as never,
    list: 'shell' as const,
    values: ['git fetch', 'bun run build'],
  },
}

describe('permanent agent approvals', () => {
  test('stores the verified absolute path and preserves existing agent grants', async () => {
    const { ctx, byId, state, content } = setup(true)
    const agent = byId.get('agent')!
    Object.assign(agent, {
      tools: ['shell', 'edit_files'],
      autoApprove: { shell: ['git status'], paths: ['/opt/shared'] },
    })
    Object.assign(content.parts[0], {
      type: 'tool-edit_file',
      input: { path: '/workspace-a/ignored.txt' },
      approvalPathStatus: 'paths',
      approvalPaths: ['ignored.txt'],
      approvalAgentPaths: ['/workspace-a/ignored.txt'],
    })
    await approveTool(ctx, {
      ...permanentDecision,
      rememberAgent: {
        ...permanentDecision.rememberAgent,
        list: 'paths',
        values: ['/workspace-a/ignored.txt'],
      },
    })
    expect(agent.autoApprove).toEqual({
      shell: ['git status'],
      paths: ['/opt/shared', '/workspace-a/ignored.txt'],
    })
    expect(state.toolApprovals).toEqual({})
  })

  test.each(
    [
      'owner',
      'agent',
      'request',
      'plan',
      'exact',
      'capacity',
      'private path',
      'path scope',
    ] as const,
  )(
    'rejects a permanent choice with an ineligible %s',
    async (reason) => {
      const { ctx, byId, session, content, state } = await hostRequest(
        reason === 'exact' ? 'printf ready > status' : 'git fetch && bun run build',
        true,
      )
      const agent = byId.get('agent')!
      if (reason === 'owner') agent.ownerId = 'user_2'
      if (reason === 'plan') Object.assign(session, { mode: 'plan' })
      if (reason === 'capacity') {
        agent.autoApprove = {
          shell: Array.from({ length: MAX_APPROVAL_PATTERNS - 1 }, (_, i) => `tool-${i}`),
        }
      }
      const pathGrant = reason === 'private path' || reason === 'path scope'
      if (pathGrant) {
        agent.tools = ['shell', 'edit_files']
        Object.assign(content.parts[0], {
          type: 'tool-edit_file',
          input: { path: '/sessions/root/note' },
          approvalPathStatus: 'paths',
          approvalAgentPaths: ['/sessions/root/note'],
          ...(reason === 'private path' && { approvalSessionRoot: '/sessions/root' }),
        })
      }
      const allowlist = agent.autoApprove
      await expect(approveTool(ctx, {
        ...permanentDecision,
        rememberAgent: {
          ...permanentDecision.rememberAgent,
          ...(reason === 'agent' && { agentId: 'other-agent' as never }),
          ...(pathGrant && {
            list: 'paths',
            values: [
              reason === 'path scope' ? '/another-path/note' : '/sessions/root/note',
            ],
          }),
        },
        ...(reason === 'request' && { approvalId: 'old-request' }),
      })).rejects.toThrow()
      expect(content.parts[0].state).toBe('approval-requested')
      expect(agent.autoApprove).toEqual(allowlist)
      expect(state.toolApprovals).toEqual({})
    },
  )
})

describe('approval notification content and delivery', () => {
  test.each([false, true])(
    'fans out one exact request per tool, routed to the root (child: %s)',
    async (child) => {
      const { ctx, stream, inserts } = setup(child)
      await notifyToolApprovals(ctx, stream as never, 'root' as never)
      const notifications = inserts.filter(
        (row) => row.table === 'notifications',
      )
      expect(notifications).toHaveLength(3)
      expect(notifications[0].fields).toMatchObject({
        sessionId: 'root',
        preview: undefined,
        approval: {
          toolCallId: 'first',
          approvalId: 'approval_first',
          sessionId: child ? 'child' : 'root',
          description: 'Push changes to the main branch',
        },
      })
      expect(notifications[2].fields).toMatchObject({
        approval: { toolCallId: 'second' },
      })
    },
  )

  test('describes host scope, command, directory and reason for a child request', async () => {
    const { ctx, stream, inserts, content } = await hostRequest(
      'npm view react | head',
      true,
    )
    content.parts[1].input.desc = '   '
    await notifyToolApprovals(ctx, stream as never, 'root' as never)
    const notices = inserts.filter(row => row.table === 'notifications')
    expect(notices[0].fields).toMatchObject({
      preview: undefined,
      approval: {
        sessionId: 'child',
        description:
          'Run outside the sandbox · npm view react | head · /workspace-a · Push changes to the main branch',
      },
    })
    expect(notices[2].fields).toMatchObject({
      preview: undefined,
      approval: {
        description: 'Run outside the sandbox · npm view react | head · /workspace-a',
      },
    })
  })

  test.each([false, true])(
    'review settles only the selected request (child: %s)',
    async (child) => {
      const { ctx, stream, notification, content } = setup(child)
      await notifyToolApprovals(ctx, stream as never, firstApproval.sessionId)
      await markRead(ctx, { notificationId: notification._id })
      expect(notification.requestState).toBe('pending')

      await approveTool(ctx, {
        ...firstApproval,
        childSessionId: child ? 'child' as never : undefined,
        approved: true,
      })
      expect(content.parts).toMatchObject([
        { state: 'approval-responded', approval: { approved: true } },
        { state: 'approval-requested' },
      ])
      expect(notification).toMatchObject({
        status: 'read',
        requestState: 'handled',
      })
    },
  )
})

describe('reviewed host requests', () => {
  test('remembers the reviewed command prefixes of a child request without resolving another request', async () => {
    const { ctx, session, state, content } = await hostRequest(
      'npm view react | head',
      true,
    )
    await approveTool(ctx, {
      ...firstApproval,
      childSessionId: 'child' as never,
      approved: true,
      remember: 'patterns',
    })
    expect(state.toolApprovals).toEqual({ shell: ['npm view', 'head'] })
    expect(content.parts).toMatchObject([
      { state: 'approval-responded', approval: { approved: true } },
      { state: 'approval-requested' },
    ])
    Object.assign(session, { workspace: { workspaceId: 'another-workspace' } })
    expect(await getApprovals(ctx, 'child' as never)).toMatchObject({
      shell: ['npm view', 'head'],
    })
    expect(await getApprovals(ctx, 'another-chat' as never)).toEqual({})
  })

  test.each([false, true])(
    'resolves an exact host request with the requested memory (remember: %s)',
    async (remembered) => {
      const command = 'printf ready > status'
      const { ctx, notification, state, content, exactKey } = await hostRequest(
        command,
        true,
      )
      const legacyKey = await exactShellKey('printf old > status', '/bin/bash')
      Object.assign(state.toolApprovals, { shellExact: [legacyKey] })
      await approveTool(ctx, {
        ...firstApproval,
        childSessionId: 'child' as never,
        approved: true,
        remember: remembered ? 'patterns' : undefined,
      })
      expect(content.parts[0]).toMatchObject({
        state: 'approval-responded',
        approval: { approved: true },
      })
      expect(state.toolApprovals).toEqual({
        shellExact: remembered ? [legacyKey, exactKey] : [legacyKey],
      })
      const args = { sessionId: notification.sessionId! }
      const permissions = await getPermissions(ctx, args)
      expect(permissions?.exactCommands).toEqual([
        { key: legacyKey, details: undefined },
        ...(remembered
          ? [{ key: exactKey, details: { command, shell: '/bin/bash' } }]
          : []),
      ])
      const outsider = { ...(ctx as object), userId: 'outsider' } as never
      expect(await getPermissions(outsider, args)).toBeNull()

      await revokeApproval(ctx, { ...args, list: 'shellExact', value: legacyKey })
      if (remembered) {
        expect((await getPermissions(ctx, args))?.exactCommands).toEqual([
          { key: exactKey, details: { command, shell: '/bin/bash' } },
        ])
        await revokeApproval(ctx, { ...args, list: 'shellExact', value: exactKey })
      }
      expect((await getPermissions(ctx, args))?.exactCommands).toEqual([])
      expect((await getState(ctx, args.sessionId))?.exactShellDetails).toBeUndefined()
      expect((await getApprovals(ctx, 'child' as never)).shellExact).toEqual([])
    },
  )

  test.each(['capacity', 'plan'] as const)(
    'rejects a stale session choice when %s changes after review',
    async (reason) => {
      const { ctx, session, state, content } = await hostRequest(
        'git fetch && bun run build',
        true,
      )
      if (reason === 'capacity') {
        Object.assign(state.toolApprovals, {
          shell: Array.from({ length: MAX_APPROVAL_PATTERNS - 1 }, (_, i) => `tool-${i}`),
        })
      } else {
        Object.assign(session, { mode: 'plan' })
      }

      await expect(approveTool(ctx, {
        ...firstApproval,
        childSessionId: 'child' as never,
        approved: true,
        remember: 'patterns',
      })).rejects.toThrow(reason === 'plan' ? 'has changed' : 'no longer available')
      expect(content.parts[0].state).toBe('approval-requested')
      expect(state.toolApprovals).not.toHaveProperty('shellExact')
      if (reason === 'capacity') {
        expect(state.toolApprovals).toMatchObject({
          shell: expect.not.arrayContaining(['git fetch']),
        })
      }
    },
  )
})

test('a saved path decision cannot claim a host launch and a manual decision can be spent once', async () => {
  const { ctx, stream, content } = await hostRequest('npm install')
  Object.assign(stream.state, { phase: 'streaming' })
  const saved = content.parts[0]!
  const call = { id: saved.toolCallId, name: 'shell', input: saved.input }
  const args = { streamId: stream._id as never, generation: 0, call }
  const claim = () => claimHostShell(ctx, { ...args, reviewKey: 'fixture-review' })
  Object.assign(saved, {
    state: 'approval-responded',
    approval: { approved: true, source: 'path' },
  })
  expect(await claim()).toBe(false)
  Object.assign(saved, { approval: { approved: true } })
  expect((await executionApprovals(ctx, args)).shellHostReview?.cwd).toBe('/workspace-a')
  expect(
    await claimHostShell(ctx, {
      ...args,
      call: { ...call, input: { ...call.input, cmd: 'pwd' } },
      reviewKey: 'fixture-review',
    }),
  ).toBe(false)
  expect(await claim()).toBe(true)
  expect(await claim()).toBe(false)
})

describe('request identity', () => {
  test('repeated parking deduplicates per recipient and tool invocation', async () => {
    const { ctx, stream, inserts } = setup()
    await notifyToolApprovals(ctx, stream as never, 'root' as never)
    const count = inserts.length
    await notifyToolApprovals(ctx, stream as never, 'root' as never)
    expect(inserts.length).toBe(count)
  })

  test('question notifications preserve one invocation containing multiple questions', async () => {
    const { ctx, stream, content, inserts } = setup()
    Object.assign(stream.state, { phase: 'awaiting_input' })
    Object.assign(content, {
      parts: [
        {
          type: `tool-${ToolNames.ASK_TOOL_NAME}`,
          toolCallId: 'ask',
          state: 'input-available',
          input: {
            questions: [
              { question: 'Which branch?' },
              { question: 'Which target?' },
            ],
          },
        },
      ],
    })
    await notifyQuestions(ctx, stream as never, 'root' as never)
    await notifyQuestions(ctx, stream as never, 'root' as never)
    const rows = inserts.filter((row) => row.table === 'notifications')
    expect(rows).toHaveLength(2)
    expect(rows[0].fields).toMatchObject({
      kind: 'input_required',
      preview: 'Which branch? (2 questions)',
      requestState: 'pending',
      attention: true,
      request: { toolCallId: 'ask', contentId: 'content' },
    })
  })
})
