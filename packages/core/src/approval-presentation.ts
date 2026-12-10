import { mcpExecutionAlias } from './mcp-tool-selection'
import { shellRetry } from './shell/retry'
import * as ToolNames from './tool-names'
import type { RememberScope } from './types/tools'

/** Explains why an otherwise remembered call still needs approval. */
export type ApprovalHold =
  | 'forbidden'
  | 'plan'
  | 'paths'
  | 'analysis'
  | 'sandbox'
  | 'retry'
  | null

export const HOLD_HINTS: Record<NonNullable<ApprovalHold>, string> = {
  sandbox: 'The sandbox could not verify this launch.',
  retry: 'This command requires broader system access in order to run.',
  forbidden: 'This command is trying to access a forbidden path.',
  plan: 'Plan mode requires read-only operations.',
  paths: 'This accesses git-ignored files or paths outside the workspace.',
  analysis: "This command's file paths cannot be automatically verified.",
}

type RememberOption = { remember: RememberScope; label: string }

/** Selects the remember scope only when it can remove the current approval hold. */
export function approvalRememberOption(
  hold: ApprovalHold,
  label: string | null,
): RememberOption | undefined {
  if (hold === 'paths') {
    return {
      remember: 'paths',
      label: 'Allow access and edits to these paths for this session',
    }
  }
  if (hold === null && label) return { remember: 'patterns', label }
}

/** Describes plan transitions consistently across approval surfaces. */
export const PLAN_APPROVALS: Record<string, PlanApprovalMeta> = {
  [ToolNames.EXIT_PLAN_MODE_TOOL_NAME]: {
    heading: 'The agent wants to start implementing the plan.',
    approveLabel: 'Approve plan',
    denyLabel: 'Keep planning',
    denyAborts: true,
  },
  [ToolNames.ENTER_PLAN_MODE_TOOL_NAME]: {
    heading: 'The agent wants to plan before making changes.',
    approveLabel: 'Enter plan mode',
    denyLabel: 'Decline',
  },
}

export type PlanApprovalMeta = {
  heading: string
  approveLabel: string
  denyLabel: string
  denyAborts?: boolean
}

/** Normalizes the legacy tool description before strict input validation. */
export function normalizeToolDescription(input: unknown) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return input
  if (!('description' in input) || 'desc' in input) return input

  const { description, ...fields } = input
  return { ...fields, desc: description }
}

/** Reads a nonblank tool description, including the legacy field. */
export function getDescription(
  input: unknown,
  field: 'desc' | 'description' = 'desc',
): string | null {
  const record = input as Record<string, unknown> | undefined
  const description = record?.[field] ?? record?.description
  return typeof description === 'string' && description.trim()
    ? description.trim()
    : null
}

export function getCommand(input: unknown): string | null {
  const command = (input as { cmd?: unknown } | undefined)?.cmd
  return typeof command === 'string' ? command : null
}

/** Selects the same command or path shown by the approval dialog. */
export function summarizeInput(toolName: string, input: unknown): string {
  if (toolName === ToolNames.SHELL_TOOL_NAME) {
    return getCommand(input) ?? JSON.stringify(input ?? {}, null, 2)
  }
  if (input && typeof input === 'object') {
    const record = input as Record<string, unknown>
    if (typeof record.command === 'string') return record.command
    if (typeof record.path === 'string') return record.path
  }
  return JSON.stringify(input ?? {}, null, 2)
}

/** Describes one approval without exposing file contents in notifications. */
export function approvalSummary(toolName: string, input: unknown): string {
  const plan = PLAN_APPROVALS[toolName]
  if (plan) return plan.heading
  const retry = toolName === ToolNames.SHELL_TOOL_NAME ? shellRetry(input) : undefined
  if (retry) {
    return `${retry.label} · Job ${retry.jobId}. ${HOLD_HINTS.retry} Agent’s reason: ${
      getDescription(input) ?? ''
    }`
  }
  if (toolName === ToolNames.SHELL_TOOL_NAME) {
    return getDescription(input) ?? 'Run a shell command'
  }
  return `${toolDisplayName(toolName, input)}: ${summarizeInput(toolName, input)}`
}

/** Shows a broker target's readable name before and after execution. */
export function toolDisplayName(
  toolName: string,
  input: unknown,
  title?: string,
) {
  if (toolName !== ToolNames.CALL_MCP_TOOL_NAME) {
    return title || mcpExecutionAlias(toolName) || toolName
  }
  const tool = input && typeof input === 'object'
    ? (input as { tool?: unknown }).tool
    : undefined
  return typeof tool === 'string' ? tool : title || toolName
}
