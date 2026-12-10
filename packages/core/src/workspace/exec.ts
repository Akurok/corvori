import { getDescription } from '../approval-presentation'
import * as ToolNames from '../tool-names'

export const EXEC_LIMITS = {
  source: 32_768,
  calls: 64,
  concurrent: 8,
  payload: 256 * 1024,
  savedResult: 4 * 1024 * 1024,
  resultPreview: 2 * 1024,
} as const

export type ScriptCall = {
  sequence: number
  name: string
  input: unknown
  loadResult?: { remainingBytes: number }
  storeResult?: { bytes: number }
}

export type ScriptReply = {
  sequence: number
  value?: unknown
  resultJson?: string
  error?: string
}

export type ExecResultInfo = {
  bytes: number
  preview: string
}

export type ScriptState =
  | { state: 'running'; calls: ScriptCall[] }
  | { state: 'complete'; value: unknown; result?: ExecResultInfo }
  | { state: 'failed'; error: string }
  | { state: 'lost' }

export type ScriptInput = {
  code: string
  desc?: string
  structured?: boolean
}

export type ScriptRef = {
  id: string
  bootId: string
}

export const EXEC_RESULT_LOAD_LIMIT_ERROR = `Saved exec results exceed the ${
  EXEC_LIMITS.savedResult / 1024 / 1024
} MiB load limit`

export const EXEC_RESULT_STORE_LIMIT_ERROR = `Stored exec results exceed the ${
  EXEC_LIMITS.savedResult / 1024 / 1024
} MiB store limit`

export function unavailableExecResult(result: ExecResultInfo) {
  return {
    status: 'result_unavailable',
    ...result,
    message:
      'The full result could not be saved. Completed tools may already have run.',
  }
}

export function execResultNumber(value: unknown) {
  if (typeof value !== 'string' || !/^r[1-9][0-9]{0,15}$/.test(value)) {
    return undefined
  }
  const number = Number(value.slice(1))
  return Number.isSafeInteger(number) ? number : undefined
}

export function isSavedExecResult(part: unknown) {
  const result = part as { type?: string; execResultNumber?: number } | null
  return result?.type === ToolNames.EXEC_TOOL_PART_TYPE
    && typeof result.execResultNumber === 'number'
}

export function isExecDiscoveryTool(name: string) {
  return name === ToolNames.LIST_TOOL_NAME || name === ToolNames.INFO_TOOL_NAME
}

export function isExecTool(name: string) {
  return name === ToolNames.EXEC_TOOL_NAME || isExecDiscoveryTool(name)
}

/** Projects the script's source, description, and state for the transcript. */
export function transcriptExecPart(part: unknown) {
  const script = part as {
    type?: string
    toolCallId?: string
    state?: string
    input?: Partial<ScriptInput>
    errorText?: string
  } | null
  if (script?.type !== ToolNames.EXEC_TOOL_PART_TYPE) return part

  const { type, toolCallId, state, errorText } = script
  const input: Partial<ScriptInput> = {}
  const code = script.input?.code
  const desc = getDescription(script.input)
  if (typeof code === 'string') input.code = code
  if (desc) input.desc = desc
  return {
    type,
    toolCallId,
    state,
    ...(Object.keys(input).length > 0 && { input }),
    ...(state === 'output-error' && typeof errorText === 'string' && {
      errorText,
    }),
  }
}

export function pendingExecScript(part: unknown) {
  const value = part as { type?: string; state?: string } | null
  return value?.type === ToolNames.EXEC_TOOL_PART_TYPE
    && value.state === 'input-available'
}

export function acceptsExecApproval(
  stream: { execApprovalPending?: boolean; state: { phase: string } },
) {
  const phase = stream.state.phase
  return !!stream.execApprovalPending
    && (phase === 'streaming' || phase === 'pending'
      || phase === 'awaiting_input')
}

export function hasRunnableScriptDecision(parts: unknown[]) {
  const active = new Set(
    parts.filter(pendingExecScript).map(part =>
      (part as { toolCallId: string }).toolCallId
    ),
  )
  return parts.some(part =>
    active.has((part as { scriptId?: string } | null)?.scriptId ?? '')
    && hasAnsweredScriptCall(part)
  )
}

function hasAnsweredScriptCall(part: unknown) {
  const child = part as {
    scriptId?: string
    state?: string
    scriptDelivered?: boolean
    scriptStarted?: boolean
  }
  return !!child?.scriptId && !child.scriptStarted && !child.scriptDelivered
    && (child.state === 'approval-responded' || child.state === 'output-denied')
}

export function isScriptChild(part: unknown) {
  return typeof (part as { scriptId?: unknown } | null)?.scriptId === 'string'
}
