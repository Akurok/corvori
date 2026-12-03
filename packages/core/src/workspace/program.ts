import * as ToolNames from '../tool-names'

export const PROGRAM_LIMITS = {
  source: 32_768,
  calls: 64,
  concurrent: 8,
  payload: 256 * 1024,
} as const

export type ProgramCall = { sequence: number; name: string; input: unknown }
export type ProgramReply = { sequence: number; value?: unknown; error?: string }
export type ProgramState =
  | { state: 'running'; calls: ProgramCall[] }
  | { state: 'complete'; value: unknown }
  | { state: 'failed'; error: string }
  | { state: 'lost' }

export type ProgramInput = { code: string }
export type ProgramRef = { id: string; bootId: string }

export function isProgramDiscoveryTool(name: string) {
  return name === ToolNames.LIST_TOOL_NAME || name === ToolNames.INFO_TOOL_NAME
}

export function isProgramTool(name: string) {
  return name === ToolNames.EXECUTE_TOOL_NAME || isProgramDiscoveryTool(name)
}

/** Hides the control part while preserving indices used by edits and replies. */
export function workspaceChatPart(part: unknown) {
  return (part as { type?: string } | null)?.type === ToolNames.PROGRAM_PART
    ? { type: 'step-start' }
    : part
}

export function pendingProgram(part: unknown) {
  const value = part as { type?: string; state?: string } | null
  return value?.type === ToolNames.PROGRAM_PART && value.state === 'input-available'
}

export function acceptsProgramApproval(
  stream: { programApprovalPending?: boolean; state: { phase: string } },
) {
  const phase = stream.state.phase
  return !!stream.programApprovalPending
    && (phase === 'streaming' || phase === 'pending'
      || phase === 'awaiting_input')
}

export function hasRunnableProgramDecision(parts: unknown[]) {
  const active = new Set(
    parts.filter(pendingProgram).map(part =>
      (part as { toolCallId: string }).toolCallId
    ),
  )
  return parts.some(part =>
    active.has((part as { programId?: string } | null)?.programId ?? '')
    && hasAnsweredProgramCall(part)
  )
}

function hasAnsweredProgramCall(part: unknown) {
  const child = part as {
    programId?: string
    state?: string
    programDelivered?: boolean
    programStarted?: boolean
  }
  return !!child?.programId && !child.programStarted && !child.programDelivered
    && (child.state === 'approval-responded' || child.state === 'output-denied')
}

export function isProgramChild(part: unknown) {
  return typeof (part as { programId?: unknown } | null)?.programId === 'string'
}
