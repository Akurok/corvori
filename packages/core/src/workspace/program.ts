import * as ToolNames from '../tool-names'

export const PROGRAM_LIMITS = {
  source: 32_768,
  calls: 64,
  concurrent: 8,
  payload: 256 * 1024,
  savedResult: 4 * 1024 * 1024,
  resultPreview: 2 * 1024,
} as const

export type ProgramCall = {
  sequence: number
  name: string
  input: unknown
  loadResult?: { remainingBytes: number }
}

export type ProgramReply = {
  sequence: number
  value?: unknown
  resultJson?: string
  error?: string
}

export type ProgramResultInfo = {
  bytes: number
  preview: string
}

export type ProgramState =
  | { state: 'running'; calls: ProgramCall[] }
  | { state: 'complete'; value: unknown; result?: ProgramResultInfo }
  | { state: 'failed'; error: string }
  | { state: 'lost' }

export type ProgramInput = { code: string }

export type ProgramRef = {
  id: string
  bootId: string
}

export const PROGRAM_RESULT_LOAD_LIMIT_ERROR =
  `Saved execute results exceed the ${
    PROGRAM_LIMITS.savedResult / 1024 / 1024
  } MiB load limit`

export function unavailableProgramResult(result: ProgramResultInfo) {
  return {
    status: 'result_unavailable',
    ...result,
    message:
      'The full result could not be saved. Completed tools may already have run.',
  }
}

export function programResultNumber(value: unknown) {
  if (typeof value !== 'string' || !/^r[1-9][0-9]{0,15}$/.test(value)) {
    return undefined
  }
  const number = Number(value.slice(1))
  return Number.isSafeInteger(number) ? number : undefined
}

export function isSavedProgramResult(part: unknown) {
  const result = part as { type?: string; programResultNumber?: number } | null
  return result?.type === ToolNames.PROGRAM_PART
    && typeof result.programResultNumber === 'number'
}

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
  return value?.type === ToolNames.PROGRAM_PART
    && value.state === 'input-available'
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
