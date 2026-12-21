/// <reference types="bun-types" />
import { approveTool } from '@cv/convex/model/chat/approvals'
import { getPermissions } from '@cv/convex/model/session/sessionQueries'
import { revokeApproval } from '@cv/convex/model/session/sessionSettings'
import { getApprovals, setApprovalMode, setApprovals } from '@cv/convex/model/session/state'
import { pendingApprovals } from '@cv/convex/model/subagent/approvals'
import type { WorkspaceToolContext } from '@cv/convex/model/tool/context'
import { executionApprovals } from '@cv/convex/model/tool/executionApprovals'
import { createWriteFileTool } from '@cv/convex/model/tool/files'
import { createShellTool } from '@cv/convex/model/tool/shellTools'
import { describe, expect, onTestFinished, test } from 'bun:test'
import { startPathSidecar } from '~/tests/helpers/path-sidecar'
import { fakeCtx } from '~/tests/setup/subagents'

const parentId = 'parent' as never
const childId = 'child' as never
const siblingId = 'sibling' as never
const approval = (toolCallId: string, type = 'tool-shell') => ({
  type,
  toolCallId,
  input: { cmd: 'git push', path: 'output.txt', content: 'hello' },
  state: 'approval-requested',
  approval: { id: `approval_${toolCallId}` },
})

function setup(
  parts: Array<ReturnType<typeof approval> & { approvalPaths?: string[] }> = [
    approval('shell'),
    approval('write', 'tool-write_file'),
  ],
) {
  const parent = { _id: parentId, ownerId: 'user_1' }
  const child = {
    _id: childId,
    ownerId: 'user_1',
    parent: { sessionId: parentId },
    title: 'Update files',
  }
  const stream = {
    _id: 'child_stream',
    sessionId: childId,
    agentId: 'agent',
    invokedBy: 'user_1',
    leaseExpiresAt: Date.now() + 60_000,
    state: {
      phase: 'awaiting_approval',
      processingMessageId: 'message',
      processingContentId: 'content',
    },
    command: { kind: 'invoke' },
  }
  const parentStream = {
    ...stream,
    _id: 'parent_stream',
    sessionId: parentId,
    state: { ...stream.state, processingContentId: 'parent_content' },
    command: { kind: 'invoke' },
  }
  const parentState = {
    _id: 'parent_state',
    sessionId: parentId,
    toolApprovals: { shell: ['git status'] },
  }
  const childState = {
    _id: 'child_state',
    sessionId: childId,
    toolApprovals: { shell: ['git status'] },
  }
  return fakeCtx({
    docs: [
      parent,
      child,
      { _id: siblingId, parent: { sessionId: parentId } },
      stream,
      parentStream,
      { _id: 'parent_content', parts: [approval('shell')] },
      parentState,
      childState,
      {
        _id: 'agent',
        name: 'Writer',
        tools: ['shell', 'read_file', 'edit_files'],
      },
      { _id: 'user_1', role: 'admin' },
      { _id: 'message', selectedVersion: 1 },
      { _id: 'content', segmentIndex: 0, version: 1, parts },
    ],
    sessionsByParent: { [parentId]: [child] },
    streamsBySession: { [childId]: [stream], [parentId]: [parentStream] },
    // The responding member has no child membership.
    membershipsBySession: { [parentId]: [{ _id: 'member', userId: 'user_1' }] },
    sessionStates: [parentState, childState],
  })
}

describe('combined command and directory approvals', () => {
  const cwd = '/tmp/shared'
  const call = {
    ...approval('shell'),
    input: { ...approval('shell').input, cmd: 'curl https://example.com | head', cwd },
    approvalPaths: [cwd],
    approvalAgentPaths: [cwd],
    approvalPathStatus: 'paths',
    approvalShellReview: { cwd, shell: 'bash', workspace: '[]', prefixes: ['curl'] },
  }
  const answer = {
    sessionId: parentId,
    childSessionId: childId,
    toolCallId: 'shell',
    approvalId: 'approval_shell',
    approved: true,
    shellPrefixes: ['curl'],
  }

  test('saves both grants in the shared session and revokes each independently', async () => {
    const { ctx } = setup([call])
    await approveTool(ctx, { ...answer, remember: 'paths' })
    expect(await getApprovals(ctx, siblingId)).toEqual({
      paths: [cwd],
      shell: ['git status', 'curl'],
    })
    await revokeApproval(ctx, { sessionId: parentId, list: 'shell', value: 'curl' })
    expect(await getApprovals(ctx, childId)).toEqual({
      paths: [cwd],
      shell: ['git status'],
    })
  })

  test('only adds both grants to the owning agent for a permanent decision', async () => {
    const { ctx, byId } = setup([call])
    byId.get('agent')!.ownerId = 'user_1'
    await approveTool(ctx, {
      ...answer,
      rememberAgent: { agentId: 'agent' as never, list: 'paths', values: [cwd] },
    })
    expect(byId.get('agent')?.autoApprove).toEqual({ paths: [cwd], shell: ['curl'] })
    expect((await getApprovals(ctx, parentId)).shell).toEqual(['git status'])
  })

  test('binds one-time access to the exact approved call', async () => {
    const { ctx, byId } = setup([call])
    await approveTool(ctx, answer)
    const stream = byId.get('child_stream')!
    stream.state = { ...stream.state as object, phase: 'streaming' }
    const policy = (input: unknown) => executionApprovals(ctx, {
      streamId: 'child_stream' as never,
      generation: 1,
      call: { id: 'shell', name: 'shell', input },
    })
    expect((await policy(call.input)).shellAccess).toMatchObject({
      once: true,
      cwd,
      prefixes: ['curl'],
    })
    expect((await policy({ ...call.input, cwd: '/other' })).shellAccess).toBeUndefined()
    expect((await getApprovals(ctx, childId)).shell).toEqual(['git status'])
  })

  test('rejects unoffered prefixes and stale Plan mode responses', async () => {
    const { ctx, byId, patches } = setup([call])
    await expect(approveTool(ctx, { ...answer, shellPrefixes: ['head'] }))
      .rejects.toThrow('no longer available')
    byId.get(parentId)!.mode = 'plan'
    await expect(approveTool(ctx, { ...answer, remember: 'paths' }))
      .rejects.toThrow('no longer available')
    expect(patches).toEqual([])
  })
})

describe('sub-agent approvals in the parent session', () => {
  test('lists pending child calls with identity and input for parent members', async () => {
    const { ctx } = setup()
    const requests = await pendingApprovals(ctx, { sessionId: parentId })
    expect(requests).toHaveLength(1)
    expect(requests[0]).toMatchObject({
      sessionId: childId,
      agentName: 'Writer',
      title: 'Update files',
      parts: [approval('shell'), approval('write', 'tool-write_file')],
    })
  })

  test('approves and denies child calls, resuming only when all are settled', async () => {
    const { ctx, byId, scheduled } = setup()
    await approveTool(ctx, {
      sessionId: parentId,
      childSessionId: childId,
      toolCallId: 'shell',
      approved: true,
      note: 'Use the test remote',
      remember: 'patterns',
    })
    expect(byId.get('content')?.parts).toMatchObject([
      {
        state: 'approval-responded',
        approval: { approved: true, note: 'Use the test remote' },
      },
      { state: 'approval-requested' },
    ])
    expect(byId.get('parent_state')?.toolApprovals).toMatchObject({
      shell: ['git status', 'git push'],
    })
    expect((await getApprovals(ctx, siblingId)).shell).toEqual([
      'git status',
      'git push',
    ])
    expect(byId.get('child_state')?.toolApprovals).toEqual({
      shell: ['git status'],
    })
    expect((byId.get('child_stream')?.state as { phase: string })?.phase).toBe(
      'awaiting_approval',
    )
    expect(scheduled).toHaveLength(0)

    await approveTool(ctx, {
      sessionId: parentId,
      childSessionId: childId,
      toolCallId: 'write',
      approved: false,
      reason: 'Do not write this file',
    })
    expect(byId.get('content')?.parts).toMatchObject([
      { state: 'approval-responded' },
      {
        state: 'output-denied',
        approval: { approved: false, reason: 'Do not write this file' },
      },
    ])
    expect((byId.get('child_stream')?.state as { phase: string })?.phase).toBe(
      'pending',
    )
    expect(scheduled).toHaveLength(1)
    expect(scheduled[0]?.args[2]).toEqual({
      streamId: 'child_stream',
      generation: 1,
    })
    expect((byId.get('parent_stream')?.state as { phase: string })?.phase).toBe(
      'awaiting_approval',
    )
    expect(byId.get('parent_content')?.parts).toEqual([approval('shell')])
    expect(await pendingApprovals(ctx, { sessionId: parentId })).toEqual([])
  })

  test('rejects unrelated children without changing their requests', async () => {
    const { ctx, byId, patches, scheduled } = setup()
    byId.get(childId)!.parent = { sessionId: 'unrelated' }
    await expect(
      approveTool(ctx, {
        sessionId: parentId,
        childSessionId: childId,
        toolCallId: 'shell',
        approved: true,
      }),
    ).rejects.toThrow('Not found')
    expect(patches).toHaveLength(0)
    expect(scheduled).toHaveLength(0)
  })

  test('rejects non-members and non-admin approval responses', async () => {
    const { ctx } = setup()
    const outsider = { ...(ctx as object), userId: 'outsider' } as never
    await expect(
      pendingApprovals(outsider, { sessionId: parentId }),
    ).rejects.toThrow('Not found')
    await expect(
      approveTool(outsider, {
        sessionId: parentId,
        childSessionId: childId,
        toolCallId: 'shell',
        approved: true,
      }),
    ).rejects.toThrow('Not found')
    await expect(
      approveTool({ ...(ctx as object), role: 'user' } as never, {
        sessionId: parentId,
        childSessionId: childId,
        toolCallId: 'shell',
        approved: true,
      }),
    ).rejects.toThrow('Forbidden')
  })

  test('restricts revocation to admin session members', async () => {
    const { ctx, patches } = setup()
    const args = { sessionId: parentId, list: 'shell', value: 'git status' } as const
    const outsider = { ...(ctx as object), userId: 'outsider' } as never
    const member = { ...(ctx as object), role: 'user' } as never
    await expect(revokeApproval(outsider, args)).rejects.toThrow('Not found')
    await expect(revokeApproval(member, args)).rejects.toThrow('Forbidden')
    expect((await getPermissions(member, args))?.canRevoke).toBe(false)
    expect(patches).toEqual([])
  })

  test('requires membership in the session that owns a shared grant', async () => {
    const { ctx } = fakeCtx({
      docs: [
        { _id: parentId, ownerId: 'owner' },
        { _id: childId, ownerId: 'owner', parent: { sessionId: parentId } },
      ],
      membershipsBySession: { [childId]: [{ _id: 'member', userId: 'user_1' }] },
    })
    const args = { sessionId: childId, list: 'shell', value: 'git status' } as const
    expect((await getPermissions(ctx, args))?.canRevoke).toBe(false)
    await expect(revokeApproval(ctx, args)).rejects.toThrow('Not found')
  })

  test('revokes session prefixes and paths for the whole task', async () => {
    const { ctx, byId, patches } = setup()
    const args = { sessionId: parentId }
    await setApprovals(ctx, parentId, 'shell', ['git push', 'git push', 'git status'])
    await setApprovals(ctx, parentId, 'paths', ['/tmp/shared', '/tmp/other'])
    await revokeApproval(ctx, { ...args, list: 'shell', value: 'git push' })
    await revokeApproval(ctx, { ...args, list: 'paths', value: '/tmp/shared' })
    const writes = patches.length
    await revokeApproval(ctx, { ...args, list: 'paths', value: '/tmp/shared' })
    expect(patches).toHaveLength(writes)

    expect(await getPermissions(ctx, args)).toEqual({
      canRevoke: true,
      commands: ['git status'],
      exactCommands: [],
      paths: ['/tmp/other'],
    })
    for (const sessionId of [childId, siblingId]) {
      expect(await getApprovals(ctx, sessionId)).toEqual({
        shell: ['git status'],
        paths: ['/tmp/other'],
      })
    }

    const state = byId.get('parent_state')!
    const pathApprovalRevision = state.pathApprovalRevision
    byId.get(parentId)!.folderId = 'new-folder'
    byId.set('new-folder', {
      _id: 'new-folder',
      ownerId: 'user_1',
      revision: 1,
      sources: [{ id: 'root', path: '/repo', label: 'repo' }],
    })
    await revokeApproval(ctx, { ...args, list: 'shell', value: 'git status' })
    expect((await getPermissions(ctx, args))?.paths).toEqual([])
    expect(state.pathApprovalRevision).toBe(pathApprovalRevision)
  })

  test('rejects stale responses after the child resumes', async () => {
    const { ctx } = setup([approval('shell')])
    const args = {
      sessionId: parentId,
      childSessionId: childId,
      toolCallId: 'shell',
      approved: true,
    }
    await approveTool(ctx, args)
    await expect(approveTool(ctx, args)).rejects.toThrow(
      'No tool approval is pending',
    )
  })
})

describe('sub-agent unrestricted access', () => {
  test('existing shell and file tools follow parent toggles in both directions', async () => {
    const { ctx } = setup()
    const context = {
      sessionId: parentId,
      ownerId: childId,
      workspaceId: 'workspace',
      workspace: {
        workspaceId: 'workspace',
        path: '/fixture',
        label: 'Fixture',
        sources: [{ id: 'fixture', path: '/fixture', label: 'Fixture' }],
      },
      approvals: () => getApprovals(ctx, childId),
      isPlanMode: async () => false,
    } as WorkspaceToolContext
    const sidecar = await startPathSidecar()
    onTestFinished(() => sidecar.close())
    const shell = await createShellTool(context)
    const write = await createWriteFileTool(context)
    const needsApproval = async (tool: unknown, input: unknown) => {
      const predicate = (
        tool as {
          needsApproval: (input: never, options: never) => Promise<boolean>
        }
      ).needsApproval
      return predicate(input as never, {} as never)
    }

    for (const mode of ['unrestricted', 'ask', 'unrestricted'] as const) {
      await setApprovalMode(ctx, parentId, mode)
      const expected = mode !== 'unrestricted'
      expect(await needsApproval(shell, { cmd: 'cat fixture.key' })).toBe(expected)
      expect(
        await needsApproval(write, { path: '.git/config', content: '' }),
      ).toBe(expected)
      expect((await getApprovals(ctx, childId)).shell).toEqual(['git status'])
    }
  })

  test('parent ask mode overrides a child snapshot with unrestricted access', async () => {
    const { ctx, byId } = setup()
    byId.get('child_state')!.toolApprovals = { mode: 'unrestricted' }
    expect((await getApprovals(ctx, childId)).mode).toBeUndefined()
  })
})

describe('shared remembered approvals', () => {
  test.each([
    { list: 'tools', values: ['write_file'] },
    { list: 'shell', values: ['git push'] },
    { list: 'paths', values: ['/tmp/shared'] },
  ] as const)(
    'shares additions and revocations for $list across existing agents',
    async ({ list, values }) => {
      const { ctx, byId } = setup()
      byId.get('child_state')!.toolApprovals = { [list]: [...values] }

      await setApprovals(ctx, parentId, list, [...values])
      for (const sessionId of [parentId, childId, siblingId]) {
        expect((await getApprovals(ctx, sessionId))[list]).toEqual([...values])
      }

      await setApprovals(ctx, parentId, list, [])
      for (const sessionId of [parentId, childId, siblingId]) {
        expect((await getApprovals(ctx, sessionId))[list]).toEqual([])
      }
    },
  )

  test('allows a legacy child edit once without saving a tool-wide grant', async () => {
    const { ctx } = setup([approval('write', 'tool-write_file')])
    await approveTool(ctx, {
      sessionId: parentId,
      childSessionId: childId,
      toolCallId: 'write',
      approved: true,
      remember: 'patterns',
    })
    for (const sessionId of [parentId, childId, siblingId]) {
      expect((await getApprovals(ctx, sessionId)).tools ?? []).not.toContain(
        'write_file',
      )
    }
  })

  test('remembers a child shell command in the shared policy', async () => {
    const { ctx } = setup([approval('shell')])
    await approveTool(ctx, {
      sessionId: parentId,
      childSessionId: childId,
      toolCallId: 'shell',
      approved: true,
      remember: 'patterns',
    })
    for (const sessionId of [parentId, childId, siblingId]) {
      expect((await getApprovals(ctx, sessionId)).shell).toContain('git push')
    }
  })

  test('approves once when the request has no verified paths to remember', async () => {
    const { ctx, byId, scheduled } = setup([
      approval('shell'),
      approval('write', 'tool-write_file'),
    ])
    byId.get(parentId)!.folderId = 'folder-1'
    byId.set('folder-1', {
      _id: 'folder-1',
      ownerId: 'user_1',
      name: 'Test',
      revision: 0,
      sources: [{ id: 'root', path: '/repo', label: 'repo' }],
    })
    await approveTool(ctx, {
      sessionId: parentId,
      childSessionId: childId,
      toolCallId: 'shell',
      approved: true,
      remember: 'paths',
    })
    expect(byId.get('content')?.parts).toMatchObject([
      { state: 'approval-responded', approval: { approved: true } },
      { state: 'approval-requested' },
    ])
    expect(scheduled).toHaveLength(0)
    expect((await getApprovals(ctx, parentId)).paths).toBeUndefined()
  })

  test.each(['shell', 'read_file', 'write_file', 'edit_file'])(
    'shares directory grants only for writable child calls (%s)',
    async (toolName) => {
      const { ctx, byId } = setup([
        {
          ...approval('call', `tool-${toolName}`),
          approvalPaths: ['/tmp/shared'],
        },
      ])
      byId.get(parentId)!.folderId = 'folder-1'
      byId.set('folder-1', {
        _id: 'folder-1',
        ownerId: 'user_1',
        name: 'Test',
        revision: 0,
        sources: [{ id: 'root', path: '/repo', label: 'repo' }],
      })
      await approveTool(ctx, {
        sessionId: parentId,
        childSessionId: childId,
        toolCallId: 'call',
        approved: true,
        remember: 'paths',
      })
      if (toolName === 'read_file') {
        // A read approval must never create a shared write grant.
        expect((await getApprovals(ctx, parentId)).paths).toBeUndefined()
        return
      }
      for (const sessionId of [parentId, childId, siblingId]) {
        expect((await getApprovals(ctx, sessionId)).paths).toEqual([
          '/tmp/shared',
        ])
      }
      const args = { sessionId: parentId }
      expect(await getPermissions(ctx, args)).toMatchObject({
        commands: ['git status'],
        exactCommands: [],
        paths: ['/tmp/shared'],
      })
      byId.get('folder-1')!.sources = [
        { id: 'moved', path: '/other', label: 'other' },
      ]
      expect((await getPermissions(ctx, args))?.paths).toEqual([])
    },
  )

  test('one-time approval leaves the shared policy and other requests untouched', async () => {
    const { ctx, byId } = setup([approval('shell')])
    const before = await getApprovals(ctx, parentId)
    await approveTool(ctx, {
      sessionId: parentId,
      childSessionId: childId,
      toolCallId: 'shell',
      approved: true,
    })
    expect(await getApprovals(ctx, parentId)).toEqual(before)
    expect(await getApprovals(ctx, siblingId)).toEqual(before)
    expect(byId.get('parent_content')?.parts).toEqual([approval('shell')])
  })
})
