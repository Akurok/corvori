import { normalizeToolDescription } from '@cv/core/approval-presentation'
import { stableStringify } from '@cv/core/stable-json'
import { SHELL_TOOL_NAME } from '@cv/core/tool-names'
import type { ToolApprovals } from '@cv/core/types/tools'

import type { Doc } from '../../_generated/dataModel'
import type { MutationCtx, QueryCtx } from '../../_generated/server'
import { error } from '../../errors'
import { minRole } from '../../lib/roles'
import { sharedSessionId } from '../../lib/subagent'
import { mergeToolApprovals } from '../../lib/tool/approval'
import type { ShellHostReview } from '../../lib/tool/shellHostApproval'
import type { ShellPathAccess } from '../../lib/tool/shellPathApproval'
import { projectKey } from '../../lib/tool/shellPathApproval'
import type { StreamExecutionArgs } from '../../validators/streams'
import { getProcessingSegmentRow } from '../messageContents'
import { getSessionWithWorkspace, workspaceKey } from '../session/folderContext'
import { getApprovals } from '../session/state'
import { ownsExecution } from '../stream/execution'

export type ExecutionApprovals = {
  sessionPaths?: string[]
  approvals?: ToolApprovals
  taskApprovalRevision?: number
  manuallyApproved?: boolean
  shellAccess?: ShellPathAccess
  sensitivePaths?: string[]
  approvedFilePath?: string
  shellHostReview?: ShellHostReview
}

export type FilesystemCall = { id: string; name: string; input: unknown }

async function activeTaskPolicy(ctx: QueryCtx, stream: Doc<'streams'>) {
  if (!stream.taskRunId) return
  const run = await ctx.db.get(stream.taskRunId)
  if (run?.status !== 'running' || run.approvalRevision === undefined) {
    return
  }
  if (run.sessionId !== stream.sessionId || run.agentId !== stream.agentId) {
    return
  }

  const task = await ctx.db.get(run.taskId)
  if (!task?.approvals || task.state === 'archived') {
    return
  }
  if (
    task.activeRunId !== run._id
    || task.approvalRevision !== run.approvalRevision
  ) {
    return
  }
  if (task.ownerId !== stream.invokedBy || task.agentId !== stream.agentId) {
    return
  }

  const [session, invoker] = await Promise.all([
    getSessionWithWorkspace(ctx, stream.sessionId),
    ctx.db.get(stream.invokedBy),
  ])
  if (!session || session.parent || !minRole(invoker?.role, 'admin')) {
    return
  }
  if (
    session.ownerId !== task.ownerId
    || session.activeAgentId !== task.agentId
  ) {
    return
  }
  if (session.scheduledTaskId !== task._id || session.taskRunId !== run._id) {
    return
  }
  if (
    session.folderId !== task.folderId
    || task.approvalWorkspaceKey !== workspaceKey(session.workspace)
  ) {
    return
  }

  return { grants: task.approvals, revision: run.approvalRevision }
}

async function manualApproval(
  ctx: QueryCtx,
  stream: Doc<'streams'>,
  call: FilesystemCall,
) {
  const row = await getProcessingSegmentRow(ctx, stream)
  for (const part of row?.parts ?? []) {
    const saved = part as {
      type?: string
      input?: unknown
      toolCallId?: string
      state?: string
      approval?: { approved?: boolean; source?: string }
      approvalCheckPaths?: string[]
      approvalSensitivePaths?: string[]
      shellAccess?: ShellPathAccess
      approvalHostReview?: ShellHostReview
    }
    if (
      saved?.toolCallId === call.id
      && saved.type === `tool-${call.name}`
      && saved.state === 'approval-responded'
      && saved.approval?.approved === true
      && saved.approval.source !== 'path'
      && stableStringify(call.name === SHELL_TOOL_NAME
        ? normalizeToolDescription(saved.input)
        : saved.input) === stableStringify(call.input)
    ) return saved
  }
}

/** Resolves the approval policy for the live invocation, including run-only grants. */
export async function executionApprovals(
  ctx: QueryCtx,
  args: StreamExecutionArgs & { call?: FilesystemCall },
): Promise<ExecutionApprovals> {
  const stream = await ctx.db.get(args.streamId)
  if (!ownsExecution(stream, args)) {
    error('Tool invocation is no longer active', 409)
  }

  const manual = args.call && await manualApproval(ctx, stream, args.call)
  return {
    ...await streamApprovalPolicy(ctx, stream),
    manuallyApproved: args.call ? !!manual : undefined,
    ...(manual?.approvalHostReview && { shellHostReview: manual.approvalHostReview }),
    ...(args.call?.name !== SHELL_TOOL_NAME && manual?.approvalCheckPaths?.[0]
      && { approvedFilePath: manual.approvalCheckPaths[0] }),
    ...(manual?.approvalSensitivePaths
      && { sensitivePaths: manual.approvalSensitivePaths }),
    ...(manual?.shellAccess && { shellAccess: manual.shellAccess }),
  }
}

/** Reads the same effective grants for parked and executing calls. */
export async function streamApprovalPolicy(
  ctx: QueryCtx,
  stream: Doc<'streams'>,
) {
  const [session, agent, task] = await Promise.all([
    getApprovals(ctx, stream.sessionId),
    ctx.db.get(stream.agentId),
    activeTaskPolicy(ctx, stream),
  ])
  const policy = agent?.ownerId === stream.invokedBy ? task : undefined

  return {
    approvals: mergeToolApprovals(
      mergeToolApprovals(session, agent?.autoApprove),
      policy?.grants,
    ),
    sessionPaths: session.paths ?? [],
    taskApprovalRevision: policy?.revision,
  }
}

/** Spends an explicit host decision before contacting the sidecar. */
export async function claimHostShell(
  ctx: MutationCtx,
  args: StreamExecutionArgs & { call: FilesystemCall; reviewKey: string },
) {
  const stream = await ctx.db.get(args.streamId)
  if (!ownsExecution(stream, args) || args.call.name !== SHELL_TOOL_NAME) return false
  const spent = stream.hostShellClaims ?? []
  if (spent.includes(args.call.id)) return false
  const decision = await manualApproval(ctx, stream, args.call)
  const review = decision?.approvalHostReview
  const access = decision?.shellAccess
  const key = access?.once ? stableStringify(access) : review?.key
  if (key !== args.reviewKey) return false

  const session = await getSessionWithWorkspace(ctx, stream.sessionId)
  const root = session?.parent ? await ctx.db.get(sharedSessionId(session)) : session
  if (
    !root || session?.contextLock
    || (!access?.sensitivePaths?.length && root.mode === 'plan')
    || (access?.workspace ?? review?.workspace) !== projectKey(session?.workspace)
  ) {
    return false
  }
  await ctx.db.patch(stream._id, { hostShellClaims: [...spent, args.call.id] })
  return true
}
