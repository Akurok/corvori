import { type ApprovalHold, getCommand } from '@cv/core/approval-presentation'
import { MAX_APPROVAL_PATTERNS } from '@cv/core/limits'
import { mcpExecutionSelectionKey } from '@cv/core/mcp-tool-selection'
import { requestsHostShell } from '@cv/core/shell/access-request'
import { stableStringify } from '@cv/core/stable-json'
import * as ToolNames from '@cv/core/tool-names'
import { mcpApprovalKey } from '@cv/core/types/mcp-catalog'
import { mcpProtocolApprovalKey } from '@cv/core/types/mcp-protocol'
import type { RememberScope } from '@cv/core/types/tools'
import type { PathApprovalStatus } from '@cv/core/workspace/path-policy'

import type { Doc } from '../../_generated/dataModel'
import { error } from '../../errors'
import type { AuthMutationCtx } from '../../functions'
import { sharedSessionId } from '../../lib/subagent'
import { agentApprovalGrant } from '../../lib/tool/agentApproval'
import { analyzeShellCommand, isFileMutationTool, isFileTool } from '../../lib/tool/approval'
import { approvalHold } from '../../lib/tool/approvalPolicy'
import { exactShellKey, hostSessionGrant, type ShellHostReview } from '../../lib/tool/shellHostApproval'
import type { ShellPathAccess } from '../../lib/tool/shellPathApproval'
import type { ApproveToolArgs } from '../../validators/messages'
import { approvalTarget, findName } from '../mcp/brokerNames'
import { allowToolPaths } from '../session/sessionWorkspace'
import { appendApprovals, getApprovals, rememberExactShellCommand, setApprovals } from '../session/state'
import type { Session } from '../session/types'

/** The tool call an approval answered. */
export type ApprovedTool = {
  toolName: string
  input: unknown
  /** Sensitive paths resolved when the approval was requested. */
  paths?: string[]
  agentPaths?: string[]
  pathStatus?: PathApprovalStatus
  recheckHold?: ApprovalHold
  sessionRoot?: string
  hostReview?: ShellHostReview
  shellAccess?: ShellPathAccess
  sensitivePaths?: string[]
}

function combinedShellList(matched: ApprovedTool, existing: string[] = []) {
  const prefixes = matched.shellAccess?.prefixes
  if (!prefixes?.length) return
  const shell = [...new Set([...existing, ...prefixes])]
  if (shell.length > MAX_APPROVAL_PATTERNS) {
    error('The command allowlist is full', 409)
  }
  return shell
}

/** Saves the complete grant to the agent running the reviewed call. */
export async function rememberAgentApproval(
  ctx: AuthMutationCtx,
  session: Session,
  matched: ApprovedTool,
  agent: Doc<'agents'>,
  reviewed: NonNullable<ApproveToolArgs['rememberAgent']>,
) {
  if (agent.ownerId !== ctx.userId) {
    error('Only the agent owner can allow permanently', 403)
  }
  const root = session.parent ? await ctx.db.get(sharedSessionId(session)) : session
  if (!root) error('This approval option is no longer available', 409)
  const hold = matched.recheckHold
    ?? approvalHold(matched.toolName, matched.input, session.mode, matched.pathStatus)
  const grant = agentApprovalGrant({
    ...matched,
    mode: root.mode,
    hold,
    paths: matched.agentPaths,
  }, agent.autoApprove)
  const unchanged = grant?.list === reviewed.list
    && stableStringify(grant.values) === stableStringify(reviewed.values)
  if (!unchanged) error('This approval option is no longer available', 409)
  const shell = combinedShellList(matched, agent.autoApprove?.shell)
  await ctx.db.patch(agent._id, {
    autoApprove: {
      ...agent.autoApprove,
      [grant.list]: grant.allowlist,
      ...(shell && { shell }),
    },
  })
}

export async function rememberApproval(
  ctx: AuthMutationCtx,
  session: Session,
  matched: ApprovedTool,
  scope: RememberScope,
) {
  if (
    matched.toolName === ToolNames.SHELL_TOOL_NAME && requestsHostShell(matched.input)
  ) {
    if (scope !== 'patterns') error('This approval option is no longer available', 409)
    return rememberHostRequest(ctx, session, matched)
  }
  if (scope === 'paths') {
    return rememberPaths(ctx, session, matched)
  }
  if (isFileMutationTool(matched.toolName)) return

  const approvals = await getApprovals(ctx, session._id)

  if (matched.toolName === ToolNames.SHELL_TOOL_NAME) {
    const command = getCommand(matched.input)
    const additions = command
      ? analyzeShellCommand(command, approvals.shell ?? []).unapproved
      : []
    if (additions.length === 0) return

    await appendApprovals(ctx, session._id, 'shell', additions)
    return
  }

  const tools = approvals.tools ?? []
  const targetKey = matched.toolName === ToolNames.CALL_MCP_TOOL_NAME
    ? mcpApprovalKey(await approvalTarget(ctx, session._id, matched.input))
    : matched.toolName === ToolNames.MCP_PROTOCOL_TOOL_NAME
    ? await protocolApproval(ctx, session, matched.input)
    : mcpExecutionSelectionKey(matched.toolName)
  if (matched.toolName === ToolNames.CALL_MCP_TOOL_NAME && !targetKey) return

  if (matched.toolName === ToolNames.MCP_PROTOCOL_TOOL_NAME && !targetKey) return

  const name = targetKey ?? matched.toolName
  if (tools.includes(name)) return

  await appendApprovals(ctx, session._id, 'tools', [name])
}

async function rememberHostRequest(
  ctx: AuthMutationCtx,
  session: Session,
  { input, hostReview }: ApprovedTool,
) {
  const sessionId = sharedSessionId(session)
  const [approvals, root] = await Promise.all([
    getApprovals(ctx, sessionId),
    ctx.db.get(sessionId),
  ])
  if (!root || !hostReview) error('This approval option is no longer available', 409)
  const grant = hostSessionGrant(input, hostReview, approvals, root.mode)
  if (!grant) error('This approval option is no longer available', 409)
  if (grant.list === 'shellExact') {
    const key = await exactShellKey(grant.command, hostReview.shell)
    if (key !== hostReview.exactKey) {
      error('This approval option is no longer available', 409)
    }
    return rememberExactShellCommand(ctx, sessionId, key, {
      command: grant.command,
      shell: hostReview.shell,
    })
  }
  if (grant.additions.length) {
    await appendApprovals(ctx, sessionId, grant.list, grant.additions)
  }
}

async function protocolApproval(
  ctx: AuthMutationCtx,
  session: Session,
  input: unknown,
) {
  const server = (input as { server?: string } | null)?.server
  if (typeof server !== 'string') return
  const binding = await findName(ctx, session._id, 'server', server)
  return binding ? mcpProtocolApprovalKey(input, binding.target) : undefined
}

/** Saves the verified paths attached to the approval request. */
async function rememberPaths(
  ctx: AuthMutationCtx,
  session: Session,
  matched: ApprovedTool,
) {
  const supportsPathGrants = matched.toolName === ToolNames.SHELL_TOOL_NAME
    || (isFileTool(matched.toolName) && matched.toolName !== ToolNames.READ_FILE_TOOL_NAME
      && matched.toolName !== ToolNames.ATTACH_FILE_TOOL_NAME)
  if (!supportsPathGrants || !matched.paths?.length) return

  const shell = matched.shellAccess?.prefixes.length
    ? combinedShellList(matched, (await getApprovals(ctx, session._id)).shell)
    : undefined
  const saved = await allowToolPaths(ctx, {
    sessionId: session._id,
    paths: matched.paths,
  })
  if (shell) {
    if (saved.length !== matched.paths.length) {
      error('The allowlist could not save every requested path', 409)
    }
    await setApprovals(ctx, session._id, 'shell', shell)
  }
  return saved
}
