import { mcpExecutionAlias } from './mcp-tool-selection'
import { shellRetry, type ShellRetryStage } from './shell/retry'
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
  sandbox: 'The sandbox could not verify this command.',
  retry: 'Allowing this command will run it outside the sandbox.',
  forbidden: 'This command is trying to access a forbidden path.',
  plan: 'Plan mode requires read-only operations.',
  paths: 'This accesses git-ignored files or paths outside the workspace.',
  analysis: "This command's file paths cannot be automatically verified.",
}

export const APPROVAL_ACTION_LABELS = {
  once: 'Allow once',
  session: 'Allow for session',
  decline: 'Decline',
  stop: 'Stop turn',
} as const

export type ApprovalGrantDetails = {
  description: string
  values?: string[]
}

export type ApprovalRememberOption = {
  remember: RememberScope
  details: ApprovalGrantDetails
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
export function approvalSummary(
  toolName: string,
  input: unknown,
  stage?: ShellRetryStage,
): string {
  const retry = toolName === ToolNames.SHELL_TOOL_NAME ? shellRetry(input) : undefined
  if (retry) {
    const scope = stage
      ? `Stage ${stage.index + 1} · ${stage.command.trimEnd()}`
      : HOLD_HINTS.retry
    return `${retry.label} · Job ${retry.jobId}. ${scope} Agent’s reason: ${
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
