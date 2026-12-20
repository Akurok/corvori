import { requestsHostShell } from '@cv/core/shell/access-request'
import * as ToolNames from '@cv/core/tool-names'
import { isPendingToolApproval } from '@cv/core/utils/tool-parts'
import { acceptsExecApproval, pendingExecScript } from '@cv/core/workspace/exec'
import { isCanonicalPathAllowed } from '@cv/core/workspace/path-policy'

import { internal } from '../../_generated/api'
import type { Doc, Id } from '../../_generated/dataModel'
import type { MutationCtx, QueryCtx } from '../../_generated/server'
import { isFileTool } from '../../lib/tool/approval'
import type { PathRecheck } from '../../validators/approvals'
import { getProcessingSegmentRow, patchSegmentParts } from '../messageContents'

export type PendingPart = {
  type: string
  state: 'approval-requested'
  input: unknown
  toolCallId: string
  approval: { id: string }
  approvalRecheckHold?: string
  approvalRecheck?: string
  approvalPaths?: string[]
  approvalAgentPaths?: string[]
  approvalCheckPaths?: string[]
  approvalShellReview?: unknown
  scriptId?: string
}

export function pendingPathCall(part: unknown): part is PendingPart {
  if (!isPendingToolApproval(part)) return false
  const call = part as PendingPart
  if (!call.toolCallId || !call.approval?.id) return false
  const name = call.type.slice(5)
  return isFileTool(name)
    || (name === ToolNames.SHELL_TOOL_NAME && !requestsHostShell(call.input))
}

function overlaps(part: PendingPart, paths: string[]) {
  if (part.approvalRecheck) return true
  const candidates = [
    ...(part.approvalPaths ?? []),
    ...(part.approvalCheckPaths ?? []),
  ]
  // Legacy or incomplete previews need a fresh sidecar check.
  return !candidates.length
    || candidates.some((path) => isCanonicalPathAllowed(path, paths))
}

type RecheckSelection = {
  previousToken?: string
  callIds?: ReadonlySet<string>
}

/** Marks overlapping requests and schedules their return to review if the worker stops. */
export async function queuePathRecheck(
  ctx: MutationCtx,
  stream: Doc<'streams'>,
  paths: string[],
  { previousToken, callIds }: RecheckSelection = {},
) {
  const messageId = stream.state.processingMessageId
  if (!messageId || (!paths.length && !previousToken)) return
  const row = await getProcessingSegmentRow(ctx, stream)
  if (!row) return
  const matching = new Set(row.parts.filter((part) => {
    if (!pendingPathCall(part)) return false
    if (callIds && !callIds.has(part.toolCallId)) return false
    return previousToken
      ? part.approvalRecheck === previousToken
      : overlaps(part, paths)
  }))
  if (!matching.size) return

  const token = crypto.randomUUID()
  const args = {
    token,
    streamId: stream._id,
    generation: stream.generation,
    messageId,
    contentId: row._id,
  }
  const parts = row.parts.map((part) =>
    matching.has(part) ? { ...part, approvalRecheck: token } : part
  )
  await patchSegmentParts(ctx, messageId, row, parts)
  await ctx.scheduler.runAfter(0, internal.actions.streams._recheckPaths, args)
  // Actions are at-most-once. A terminated worker must release its prompts too.
  await ctx.scheduler.runAfter(60_000, internal.streams._finishPathRecheck, args)
}

function isWaitingForReview(stream: Doc<'streams'>) {
  return acceptsExecApproval(stream)
    || stream.state.phase === 'awaiting_approval'
    || stream.state.phase === 'awaiting_input'
}

/** Rechecks the root chat and each of its (flat) subagent sessions. */
export async function recheckChatPaths(
  ctx: MutationCtx,
  root: Id<'sessions'>,
  paths: string[],
) {
  const children = await ctx.db.query('sessions')
    .withIndex('by_parentSessionId', (q) => q.eq('parent.sessionId', root))
    .collect()
  for (const id of [root, ...children.map((child) => child._id)]) {
    const stream = await ctx.db.query('streams')
      .withIndex('by_sessionId', (q) => q.eq('sessionId', id)).first()
    if (
      stream && isWaitingForReview(stream)
      && stream.leaseExpiresAt > Date.now()
    ) {
      await queuePathRecheck(ctx, stream, paths)
    }
  }
}

/** Resolves only requests still owned by this worker on the original parked segment. */
export async function recheckSegment(ctx: QueryCtx, args: PathRecheck) {
  const stream = await ctx.db.get(args.streamId)
  if (!stream || !isWaitingForReview(stream)) return
  if (
    stream.state.processingMessageId !== args.messageId
    || stream.leaseExpiresAt <= Date.now()
  ) return
  const row = await getProcessingSegmentRow(ctx, stream)
  if (row?._id !== args.contentId) return
  let calls = row.parts.filter(pendingPathCall).filter((part) =>
    part.approvalRecheck === args.token
  )
  // An exec cell can resume for one decision while another is still checked.
  if (stream.generation !== args.generation) {
    const scripts = new Set(
      row.parts.filter(pendingExecScript).map((part) => part.toolCallId),
    )
    calls = calls.filter((part) => part.scriptId && scripts.has(part.scriptId))
  }
  if (calls.length) return { stream, row, calls }
}
