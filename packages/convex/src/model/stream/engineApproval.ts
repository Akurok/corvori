'use node'

import { getCommand } from '@cv/core/approval-presentation'
import type { PollResult } from '@cv/core/shell/job-protocol'
import { shellRetry } from '@cv/core/shell/retry'
import * as ToolNames from '@cv/core/tool-names'
import type { FolderWorkspace } from '@cv/core/types/workspace'
import { isPendingToolApproval } from '@cv/core/utils/tool-parts'
import { canonicalApprovalPaths, pathApprovalStatus, type PathCheckResult } from '@cv/core/workspace/path-policy'
import type { UIMessage } from 'ai'

import { internal } from '../../_generated/api'
import type { Id } from '../../_generated/dataModel'
import type { ActionCtx } from '../../_generated/server'
import { ToolError } from '../../errors'
import { analyzeShellPathCandidates, fileToolPath, isFileTool, mergeToolApprovals } from '../../lib/tool/approval'
import type { ShellPathReview } from '../../lib/tool/shellPathApproval'
import { exactShellKey, type ShellRetryReview } from '../../lib/tool/shellRetryApproval'
import { postSidecar } from '../sidecar'
import { checkShellToolPaths, checkToolPaths } from '../tool/paths'
import { workspaceSandbox } from '../tool/shellLaunchPolicy'
import { type prepare } from './engineSetup'

export function hasAwaitingApproval(parts: UIMessage['parts']) {
  return parts.some(isPendingToolApproval)
}

export const FILE_MUTATION_TOOL_TYPES = new Set<string>([
  ToolNames.WRITE_FILE_TOOL_PART_TYPE,
  ToolNames.EDIT_FILE_TOOL_PART_TYPE,
])

export type ApprovalContext = {
  sessionId: Id<'sessions'>
  workspaceId: string
  workspace?: FolderWorkspace
  shell?: string
  allowedPaths?: string[]
}

/**
 * Attach what an approval request needs beyond its input: a simulated diff for
 * file mutations, and resolved paths for file and shell access.
 */
export async function attachApprovalPreviews(
  ctx: ActionCtx,
  setup: NonNullable<Awaited<ReturnType<typeof prepare>>>,
  parts: UIMessage['parts'],
  runtime = setup.toolRuntime,
): Promise<UIMessage['parts']> {
  const workspaceId = setup.workspace?.workspaceId
  if (!workspaceId) return parts

  const [allowedPaths, approvalSessionRoot] = await Promise.all([
    previewPaths(ctx, setup),
    workspaceApprovalSessionRoot(setup, parts),
  ])
  const context = {
    sessionId: setup.workspaceSessionId,
    workspaceId,
    workspace: setup.workspace,
    shell: runtime?.current.shell,
    allowedPaths,
  }
  const result = await Promise.all(parts.map(async (part) => {
    const review = 'toolCallId' in part
      ? runtime?.shellPathReviews?.get(part.toolCallId)
      : undefined
    const preview = await withApprovalPreview(ctx, context, part, review)
    return approvalSessionRoot && isFilesystemApproval(part)
      ? { ...preview, approvalSessionRoot }
      : preview
  }))

  return result as UIMessage['parts']
}

function isFilesystemApproval(part: UIMessage['parts'][number]) {
  return isPendingToolApproval(part) && (
    part.type === ToolNames.SHELL_TOOL_PART_TYPE
    || isFileTool(part.type.replace(/^tool-/, ''))
  )
}

async function workspaceApprovalSessionRoot(
  setup: NonNullable<Awaited<ReturnType<typeof prepare>>>,
  parts: UIMessage['parts'],
) {
  if (!setup.workspace?.sessionFiles || !parts.some(isFilesystemApproval)) return

  const location = await postSidecar<{ root: string }>('/session-files/root', {
    sessionId: setup.workspaceSessionId,
  }).catch(() => undefined)

  return location?.root
}

async function previewPaths(
  ctx: ActionCtx,
  { stream, agent }: NonNullable<Awaited<ReturnType<typeof prepare>>>,
) {
  if (stream.taskRunId) {
    const { approvals } = await ctx.runQuery(
      internal.streams._getExecutionApprovals,
      {
        streamId: stream._id,
        generation: stream.generation,
      },
    )
    return approvals?.paths
  }
  const approvals = await ctx.runQuery(internal.sessions._getApprovals, {
    sessionId: stream.sessionId,
  })
  return mergeToolApprovals(approvals ?? undefined, agent.autoApprove)?.paths
}

async function withApprovalPreview(
  ctx: ActionCtx,
  context: ApprovalContext,
  part: UIMessage['parts'][number],
  review?: ShellPathReview,
) {
  if (!isPendingToolApproval(part)) return part

  const retry = part.type === ToolNames.SHELL_TOOL_PART_TYPE
    && shellRetry((part as { input?: unknown }).input)
  if (retry) {
    return withRetryApprovalPreview(ctx, context, part, retry.jobId)
  }

  if (isFileTool(part.type.replace(/^tool-/, ''))) {
    const checked = await withFileApprovalPaths(context, part)
    return FILE_MUTATION_TOOL_TYPES.has(part.type)
      ? withPreviewDiff(context, checked)
      : checked
  }

  return part.type === ToolNames.SHELL_TOOL_PART_TYPE
    ? withApprovalPaths(context, part, review)
    : part
}

async function withRetryApprovalPreview(
  ctx: ActionCtx,
  context: ApprovalContext,
  part: UIMessage['parts'][number],
  jobId: string,
) {
  const ref = await ctx.runQuery(internal.shellJobs._findReference, {
    sessionId: context.sessionId,
    jobId,
  })
  if (!ref) throw new ToolError('The shell job for this retry is no longer available')

  const status = await postSidecar<PollResult>('/shell/poll', {
    sessionId: context.sessionId,
    jobId: ref.jobId,
    offset: 0,
    limit: 0,
  })
  if (!status.retryCwd) throw new ToolError('This shell retry is no longer available')

  const command = getCommand((part as { input?: unknown }).input)
  const approvalRetryReview = await retryReview(command, status)
  if (status.retryStage && !approvalRetryReview) {
    throw new ToolError('Cannot verify the shell stage for this retry')
  }

  return {
    ...part,
    ...(approvalRetryReview && { approvalRetryReview }),
    ...(status.sandboxDenials?.length && { sandboxDenials: status.sandboxDenials }),
  }
}

async function retryReview(
  command: string | null,
  status: PollResult,
): Promise<ShellRetryReview | undefined> {
  const { retryShell, retryStage } = status
  if (!command || !retryShell) return
  const shell = retryShell.path
  const qualified = !retryShell.interactive
    && (await workspaceSandbox(shell)).qualified
  return {
    shell,
    ...(qualified && { qualified: true }),
    exactKey: await exactShellKey(command, shell),
    ...(retryStage && { stage: retryStage }),
  }
}

async function withFileApprovalPaths(
  context: ApprovalContext,
  part: UIMessage['parts'][number],
) {
  const path = fileToolPath(part.type.replace(/^tool-/, ''),
    (part as { input?: unknown }).input)
  if (!path) return part
  const result = await checkToolPaths(
    [path],
    context,
    context.allowedPaths,
    { literal: true },
  )
  return withPathApprovalResult(part, result)
}

type PreviewDiffInput = {
  path?: string
  content?: string
  edits?: unknown
}

export async function withPreviewDiff(
  context: ApprovalContext,
  part: UIMessage['parts'][number],
) {
  const input = (part as { input?: PreviewDiffInput }).input
  if (!input?.path) return part

  try {
    const { diff, path } = await postSidecar<{ diff: string; path?: string }>(
      '/workspace/preview-diff',
      {
        ...context,
        filePath: input.path,
        content: input.content,
        edits: input.edits,
      },
    )
    if (!diff) return part
    return { ...part, previewDiff: diff, previewPath: path }
  } catch {
    return part
  }
}

export async function withApprovalPaths(
  context: ApprovalContext,
  part: UIMessage['parts'][number],
  review?: ShellPathReview,
) {
  const input = (part as { input?: { cmd?: string; cwd?: string } }).input
  if (shellRetry(input)) return part
  const command = input?.cmd
  if (typeof command !== 'string') return part

  const result = await checkShellToolPaths(
    command,
    context,
    context.allowedPaths,
    input?.cwd,
  )

  if (!review) return withPathApprovalResult(part, result)

  // A URL or an opaque argument can prevent operand analysis. The launch gate
  // independently checked the working directory before requesting approval.
  if (!result && !analyzeShellPathCandidates(command).complete) {
    return {
      ...part,
      approvalPathStatus: 'paths',
      approvalPaths: [review.cwd],
      approvalAgentPaths: [review.cwd],
      approvalCheckPaths: [review.cwd],
      approvalShellReview: review,
    }
  }
  const preview = withPathApprovalResult(part, result)
  const includesCwd = preview.approvalPathStatus === 'paths'
    && preview.approvalPaths?.includes(review.cwd)
  return includesCwd
    ? { ...preview, approvalShellReview: review }
    : preview
}

function withPathApprovalResult(
  part: UIMessage['parts'][number],
  result: PathCheckResult | null,
) {
  // Keep the resolved targets for grants saved while this request was prepared.
  const candidates = result?.complete
    ? result.resolved.filter((item, index) => index === 0 || item.allowed)
      .map((item) => item.absolutePath)
    : []
  const agentPaths = canonicalApprovalPaths(result)
  return {
    ...part,
    approvalPathStatus: pathApprovalStatus(result),
    ...(agentPaths && { approvalAgentPaths: agentPaths }),
    ...(candidates.length && { approvalCheckPaths: [...new Set(candidates)] }),
    ...(result?.complete && result.uncovered.length
      ? { approvalPaths: result.uncovered }
      : {}),
  }
}
