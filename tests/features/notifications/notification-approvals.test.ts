import type { Doc } from '@cv/convex/_generated/dataModel'
import { exactShellKey } from '@cv/convex/lib/tool/shellRetryApproval'
import { approveTool } from '@cv/convex/model/chat/approvals'
import { markRead, notifyQuestions, notifyToolApprovals } from '@cv/convex/model/notifications/records'
import { getPermissions } from '@cv/convex/model/session/sessionQueries'
import { revokeApproval } from '@cv/convex/model/session/sessionSettings'
import { getApprovals, getState } from '@cv/convex/model/session/state'
import { streamApprovalPolicy } from '@cv/convex/model/tool/executionApprovals'
import type { ShellRetryStage } from '@cv/core/shell/retry'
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

async function retryRequest(
  command: string,
  child = false,
  stage?: ShellRetryStage,
) {
  const fixture = setup(child)
  const shell = '/bin/bash'
  const exactKey = await exactShellKey(command, shell)
  for (const part of fixture.content.parts) {
    Object.assign(part, {
      input: { ...part.input, cmd: command, retry: { jobId: '1' } },
      approvalRetryReview: { shell, exactKey, ...(stage && { stage }) },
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
  test('saves checked retry prefixes to the running agent for future chats', async () => {
    const { ctx, byId, stream, state, content } = await retryRequest(
      'npm view react | head',
      true,
      { command: 'npm view react ', index: 0, operator: '|', exitCode: 1 },
    )
    Object.assign(byId.get('agent')!, { autoApprove: { shell: ['git status'] } })
    await approveTool(ctx, {
      ...permanentDecision,
      rememberAgent: { ...permanentDecision.rememberAgent, values: ['npm view'] },
    })
    expect(byId.get('agent')?.autoApprove).toEqual({
      shell: ['git status', 'npm view'],
    })
    expect(state.toolApprovals).toEqual({})
    expect(content.parts).toMatchObject([
      { state: 'approval-responded', approval: { approved: true } },
      { state: 'approval-requested' },
    ])
    const future = { ...stream, sessionId: 'another-chat' } as unknown as Doc<'streams'>
    expect((await streamApprovalPolicy(ctx, future)).approvals?.shell)
      .toEqual(['git status', 'npm view'])
  })

  test('stores the verified absolute path and preserves existing agent grants', async () => {
    const { ctx, byId, state, content } = setup(true)
    const agent = byId.get('agent')!
    Object.assign(agent, {
      autoApprove: { shell: ['git status'], paths: ['/opt/shared'] },
    })
    Object.assign(content.parts[0], {
      input: { cmd: 'cat ignored.txt' },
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
      const { ctx, byId, session, content, state } = await retryRequest(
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
        Object.assign(content.parts[0], {
          input: { cmd: 'cat note' },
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
          outsideSandbox: false,
        },
      })
      expect(notifications[2].fields).toMatchObject({
        approval: { toolCallId: 'second' },
      })
    },
  )

  test('describes a child retry without its shell command or stage', async () => {
    const { ctx, stream, inserts, content } = await retryRequest(
      'npm view react | head',
      true,
      { command: 'npm view react ', index: 0, operator: '|', exitCode: 1 },
    )
    content.parts[1].input.desc = '   '
    await notifyToolApprovals(ctx, stream as never, 'root' as never)
    const notices = inserts.filter(row => row.table === 'notifications')
    expect(notices[0].fields).toMatchObject({
      preview: undefined,
      approval: {
        sessionId: 'child',
        description: 'Push changes to the main branch',
        outsideSandbox: true,
      },
    })
    expect(notices[2].fields).toMatchObject({
      preview: undefined,
      approval: { description: undefined, outsideSandbox: true },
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

describe('reviewed shell retries', () => {
  test('remembers the failed stage of a child retry without resolving another request', async () => {
    const { ctx, session, state, content } = await retryRequest(
      'npm view react | head',
      true,
      { command: 'npm view react ', index: 0, operator: '|', exitCode: 1 },
    )
    await approveTool(ctx, {
      ...firstApproval,
      childSessionId: 'child' as never,
      approved: true,
      remember: 'patterns',
    })
    expect(state.toolApprovals).toEqual({ shell: ['npm view'] })
    expect(content.parts).toMatchObject([
      { state: 'approval-responded', approval: { approved: true } },
      { state: 'approval-requested' },
    ])
    Object.assign(session, { workspace: { workspaceId: 'another-workspace' } })
    expect(await getApprovals(ctx, 'child' as never)).toMatchObject({
      shell: ['npm view'],
    })
    expect(await getApprovals(ctx, 'another-chat' as never)).toEqual({})
  })

  test.each([false, true])(
    'resolves an exact retry with the requested memory (remember: %s)',
    async (remembered) => {
      const command = 'printf ready > status'
      const { ctx, notification, state, content, exactKey } = await retryRequest(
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
      const { ctx, session, state, content } = await retryRequest(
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
      })).rejects.toThrow('no longer available')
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
