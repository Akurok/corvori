'use node'

import { validateTypes } from '@ai-sdk/provider-utils'
import { getDescription } from '@cv/core/approval-presentation'
import { STREAM_PATCH_INTERVAL_MS } from '@cv/core/const'
import { stableStringify } from '@cv/core/stable-json'
import * as ToolNames from '@cv/core/tool-names'
import { isMcpResult } from '@cv/core/types/mcp-result'
import { hasPendingYield } from '@cv/core/utils/yield'
import { EXEC_LIMITS, type ScriptCall, type ScriptReply } from '@cv/core/workspace/exec'
import type { ToolExecutionOptions } from 'ai'

import { internal } from '../../_generated/api'
import { extractErrorMessage } from '../../errors'
import { resolveOffloadedOutput } from '../stream/historyContent'
import { isPendingSleep, startSleep } from '../stream/sleep'
import { hasOutputRef, withoutFileImageBytes } from '../stream/toolOutput'
import { discoverExecTool } from '../tool/execDefinition'
import { TOOL_ACCESS_DENIED, TOOL_RUNTIME_UNAVAILABLE, TOOL_UNAVAILABLE } from '../tool/lookupErrors'
import { findToolName, providerToolName } from '../tool/manifest'
import { McpWatcherDetached } from '../tool/mcpOperation'
import { mcpToScriptOutput } from '../tool/mcpOutput'
import { liveToolRuntime } from '../tool/sessionTools'
import { SHELL_DESCRIPTION_REQUIRED } from '../tool/shellApproval'
import { childId, type Invocation, type Journal, type ScriptPart } from './parts'
import { recoverShell } from './shell'

export const unknownOutcome =
  'Execution was interrupted. Its outcome is unknown. Inspect the workspace before repeating this operation.'

function shellWait(part: ScriptPart) {
  const output = part.output as
    | { waitUntil?: number; status?: string }
    | undefined
  return output?.status === 'running' && typeof output.waitUntil === 'number'
}

export type ChildResult =
  | ScriptReply
  | 'approval'
  | 'input'
  | 'sleep'
  | 'handoff'

const fileResultParts = new Set<string>([
  ToolNames.READ_FILE_TOOL_PART_TYPE,
  ToolNames.WRITE_FILE_TOOL_PART_TYPE,
  ToolNames.EDIT_FILE_TOOL_PART_TYPE,
])

function childOutput(run: Invocation, part: ScriptPart) {
  const value = withoutFileImageBytes(part).output ?? null
  if (!run.structured || typeof value !== 'string') return value

  const isDefinition = part.type === `tool-${ToolNames.SEARCH_MCP_TOOLS_NAME}`
  if (!isDefinition && !fileResultParts.has(part.type)) return value

  try {
    const decoded: unknown = JSON.parse(value)
    if (decoded && typeof decoded === 'object') {
      if (isDefinition || ('path' in decoded && typeof decoded.path === 'string')) {
        return decoded
      }
    }
  } catch {
    // Leave text replies intact.
  }
  return value
}

async function completed(
  run: Invocation,
  sequence: number,
  part: ScriptPart,
): Promise<ChildResult> {
  if (shellWait(part)) return 'handoff'
  const full = hasOutputRef(part)
    ? await resolveOffloadedOutput(run.ctx, part)
    : part
  let value = childOutput(run, full as ScriptPart)
  if (isMcpResult(value)) {
    const names = run.setup.toolRuntime?.current.names
    const canReadOutput = names?.includes(ToolNames.READ_MCP_OUTPUT_TOOL_NAME)
    value = mcpToScriptOutput(value, canReadOutput ?? true, run.structured)
  } else if (
    part.type === ToolNames.READ_ATTACHMENT_TOOL_PART_TYPE
    && typeof value === 'object'
    && value && 'kind' in value && value.kind === 'media'
  ) {
    const { url: _url, ...metadata } = value as Record<string, unknown>
    value = metadata
  }
  if (
    (part.type === ToolNames.SHELL_TOOL_PART_TYPE
      || part.type === ToolNames.SHELL_OUTPUT_TOOL_PART_TYPE)
    && value && typeof value === 'object'
  ) {
    const { term: _term, termOffset: _offset, ...compact } = value as Record<
      string,
      unknown
    >
    value = compact
  }
  return Buffer.byteLength(JSON.stringify(value)) > EXEC_LIMITS.payload
    ? { sequence, error: 'Tool result exceeds the script transfer limit' }
    : { sequence, value }
}

async function failChild(
  journal: Journal,
  part: ScriptPart,
  sequence: number,
  error: string,
) {
  await journal.put({
    ...part,
    state: 'output-error',
    preliminary: false,
    errorText: error,
  })
  return ({ sequence, error })
}

/** These handlers reattach their existing cursor or transfer by tool call ID. */
function isResumableAttachment(name: string) {
  return [
    ToolNames.READ_ATTACHMENT_TOOL_NAME,
    ToolNames.COPY_ATTACHMENT_TOOL_NAME,
    ToolNames.ATTACH_FILE_TOOL_NAME,
  ]
    .includes(name)
}

async function resumeChild(
  run: Invocation,
  journal: Journal,
  part: ScriptPart,
  call: ScriptCall,
): Promise<ChildResult | undefined> {
  const { sequence, name } = call

  if (part.state === 'approval-requested') {
    return 'approval'
  }
  if (part.state === 'input-available' && part.scriptYieldQueued) {
    return { sequence, value: { queued: true } }
  }
  if (part.state === 'input-available' && part.scriptWaitingForInput) {
    return 'input'
  }
  if (isPendingSleep(part) && part.sleepUntil !== undefined) {
    if (Date.now() < part.sleepUntil) return 'sleep'
    const output = { wakeAt: part.sleepUntil }
    await journal.put({ ...part, state: 'output-available', output })
    return { sequence, value: output }
  }
  if (part.state === 'output-denied') {
    return {
      sequence,
      error: part.approval?.note || part.approval?.reason
        || 'User denied this operation',
    }
  }
  if (part.state === 'output-error') {
    return { sequence, error: part.errorText ?? 'Workspace operation failed' }
  }
  if (part.state === 'output-available' && !part.preliminary) {
    return completed(run, sequence, part)
  }
  if (part.scriptStarted && !isResumableAttachment(name)) {
    if (name === 'shell' && await recoverShell(run, journal, part)) {
      return 'handoff'
    }
    if (part.mcpOperationId) return 'handoff'
    return failChild(journal, part, sequence, unknownOutcome)
  }
  if (part.approval?.source === 'path') {
    const prepared = (run.setup.output.parts as ScriptPart[]).find(entry =>
      entry.toolCallId === part.toolCallId
    )
    if (prepared?.approval?.source !== 'path') return 'handoff'
  }
}

/** Commits the execution reservation before invoking any host operation. */
async function executeChild(
  run: Invocation,
  journal: Journal,
  part: ScriptPart,
  sequence: number,
  execute: () => unknown,
) {
  const started = {
    ...part,
    scriptStarted: true,
    scriptStartedAt: part.scriptStartedAt ?? Date.now(),
  }
  await journal.put(started)
  run.signal.throwIfAborted()

  let output: unknown = await execute()
  if (output && typeof output === 'object' && Symbol.asyncIterator in output) {
    output = await streamChildProgress(
      journal,
      started,
      output as AsyncIterable<unknown>,
    )
  }

  const result = {
    ...started,
    state: 'output-available',
    output: output ?? null,
    preliminary: false,
  }
  await journal.put(result)

  return completed(run, sequence, result)
}

function progressStateKey(value: unknown) {
  if (!value || typeof value !== 'object') return ''
  const snapshot = value as {
    jobId?: string
    status?: string
    waitUntil?: number
    waiting?: boolean
  }
  const waiting = snapshot.waiting ? '1' : '0'
  return `${snapshot.jobId ?? ''}:${snapshot.status ?? ''}:${
    snapshot.waitUntil ?? ''
  }:${waiting}`
}

/** Throttles preliminary SSE progress writes while flushing state transitions immediately. */
async function streamChildProgress(
  journal: Journal,
  started: ScriptPart,
  stream: AsyncIterable<unknown>,
) {
  let latestOutput: unknown
  let pending: ScriptPart | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  let inFlight: Promise<void> | undefined
  const failure: { failed: boolean; error?: unknown } = { failed: false }
  let lastStarted = -Infinity
  let lastStateKey: string | undefined

  const remaining = () => STREAM_PATCH_INTERVAL_MS - (performance.now() - lastStarted)

  const clearTimer = () => {
    clearTimeout(timer)
    timer = undefined
  }

  const schedule = () => {
    if (!pending || timer || inFlight || failure.failed) return
    timer = setTimeout(() => {
      void flush()
    }, Math.max(0, Math.ceil(remaining())))
  }

  const flush = () => {
    clearTimer()
    const part = pending
    if (!part || inFlight || failure.failed) return undefined
    pending = undefined
    lastStarted = performance.now()
    inFlight = Promise.resolve()
      .then(() => journal.put(part))
      .catch((error: unknown) => {
        if (!failure.failed) {
          failure.failed = true
          failure.error = error
        }
      })
      .finally(() => {
        inFlight = undefined
        schedule()
      })
    return inFlight
  }

  try {
    for await (const progress of stream) {
      if (failure.failed) throw failure.error
      latestOutput = progress
      const stateKey = progressStateKey(progress)
      const immediate = lastStateKey === undefined || stateKey !== lastStateKey
      lastStateKey = stateKey
      pending = {
        ...started,
        state: 'output-available',
        output: progress,
        preliminary: true,
      }
      if (immediate) {
        clearTimer()
        if (inFlight) await inFlight
        if (failure.failed) throw failure.error
        await flush()
        if (failure.failed) throw failure.error
      } else if (!inFlight && remaining() <= 0) {
        void flush()
      } else {
        schedule()
      }
    }
  } finally {
    pending = undefined
    clearTimer()
    await inFlight
  }
  if (failure.failed) throw failure.error
  return latestOutput
}

const isTurnTool = (name: string) =>
  name === ToolNames.ASK_TOOL_NAME
  || name === ToolNames.YIELD_TOOL_NAME
  || name === ToolNames.TASK_TOOL_NAME
  || name === ToolNames.SEND_MESSAGE_TOOL_NAME
  || name === ToolNames.SLEEP_TOOL_NAME

async function runTurnTool(
  run: Invocation,
  journal: Journal,
  part: ScriptPart,
  { name, sequence }: ScriptCall,
): Promise<ChildResult> {
  if (name === ToolNames.SLEEP_TOOL_NAME) {
    const sleepUntil = startSleep(part.input)
    if (sleepUntil === undefined) {
      return failChild(journal, part, sequence, 'Invalid sleep duration')
    }
    await journal.put({ ...part, state: 'input-available', sleepUntil })
    return 'sleep'
  }
  if (name === ToolNames.ASK_TOOL_NAME) {
    await journal.put({
      ...part,
      state: 'input-available',
      scriptWaitingForInput: true,
    })
    return 'input'
  }
  if (name === ToolNames.YIELD_TOOL_NAME) {
    const queued = journal.parts.filter(item =>
      item.toolCallId !== part.toolCallId
      && (!item.scriptId || item.scriptYieldQueued)
    )
    if (hasPendingYield(queued)) {
      return failChild(journal, part, sequence, 'Only one yield may be queued per turn')
    }
    await journal.put({
      ...part,
      state: 'input-available',
      scriptYieldQueued: true,
    })
    return { sequence, value: { queued: true } }
  }

  if (
    run.setup.ensureChangesPrepared
    && !(await run.setup.ensureChangesPrepared())
  ) {
    return 'handoff'
  }
  await journal.put({
    ...part,
    state: 'input-available',
    scriptTaskPending: true,
  })
  const settled = await run.ctx.runMutation(internal.streams._startScriptTask, {
    ...run.execution,
    toolCallId: part.toolCallId!,
  })
  if (!settled) return 'handoff'
  await journal.put(settled)

  return settled.state === 'output-error'
    ? { sequence, error: settled.errorText }
    : completed(run, sequence, settled)
}

export async function discoverTools(
  run: Invocation,
  call: ScriptCall,
): Promise<ScriptReply> {
  try {
    const runtime = await liveToolRuntime(run.setup.toolRuntime)
    return {
      sequence: call.sequence,
      value: await discoverExecTool(runtime, call.name, call.input),
    }
  } catch (cause) {
    run.signal.throwIfAborted()
    return { sequence: call.sequence, error: extractErrorMessage(cause) }
  }
}

export async function runChild(
  run: Invocation,
  journal: Journal,
  parent: ScriptPart,
  call: ScriptCall,
): Promise<ChildResult> {
  const { sequence } = call
  const id = childId(call, parent)
  const part = journal.byId(id)
  const name = part?.type.slice('tool-'.length) ?? ''
  if (
    !part || part.scriptId !== parent.toolCallId
    || providerToolName(name) !== call.name
    || stableStringify(part.input) !== stableStringify(call.input)
  ) throw new Error('Workspace call identity changed')

  const boundCall = { ...call, name }
  const resumed = await resumeChild(run, journal, part, boundCall)
  if (resumed !== undefined) return resumed

  const runtime = await liveToolRuntime(run.setup.toolRuntime)
  if (!runtime) return failChild(journal, part, sequence, TOOL_RUNTIME_UNAVAILABLE)
  const current = findToolName(runtime.current, call.name)
  if (current !== name) {
    const message = current
      ? 'This tool changed before it could run.'
      : TOOL_ACCESS_DENIED
    return failChild(journal, part, sequence, message)
  }
  const tool = Object.hasOwn(runtime.tools, name)
    ? runtime.tools[name]
    : undefined
  const execute = tool?.execute
  if (!tool || (!execute && !isTurnTool(name))) {
    return failChild(journal, part, sequence, TOOL_UNAVAILABLE)
  }

  const options: ToolExecutionOptions<unknown> = {
    toolCallId: id,
    messages: run.setup.messages,
    context: undefined,
    abortSignal: run.signal,
  }
  try {
    await runtime.assertAccess(name, id)
    const input = await validateTypes({
      value: call.input,
      schema: tool.inputSchema,
    })
    const gate = tool.needsApproval
    const needsApproval = typeof gate === 'function'
      ? await gate(input, options)
      : gate
    if (needsApproval && name === 'shell' && !getDescription(input)) {
      return failChild(journal, part, sequence, SHELL_DESCRIPTION_REQUIRED)
    }
    if (needsApproval && !part.approval?.approved) {
      await journal.requestApproval({
        ...part,
        state: 'approval-requested',
        approval: { id: 'approval-' + id },
      }, runtime)
      return 'approval'
    }
    if (!execute) return await runTurnTool(run, journal, part, boundCall)
    return await executeChild(run, journal, part, sequence, () => execute(input, options))
  } catch (cause) {
    run.signal.throwIfAborted()
    if (cause instanceof McpWatcherDetached) return 'handoff'
    return failChild(journal, part, sequence, extractErrorMessage(cause))
  }
}
