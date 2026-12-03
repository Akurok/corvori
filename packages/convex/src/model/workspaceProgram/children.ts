'use node'

import { validateTypes } from '@ai-sdk/provider-utils'
import { getDescription } from '@cv/core/approval-presentation'
import { SHELL_OUTPUT_TOOL_PART_TYPE, SHELL_TOOL_PART_TYPE } from '@cv/core/const'
import { stableStringify } from '@cv/core/stable-json'
import { isWorkspaceFunction, PROGRAM_LIMITS, type ProgramCall, type ProgramReply } from '@cv/core/workspace/program'
import type { ToolExecutionOptions } from 'ai'

import { extractErrorMessage } from '../../errors'
import { resolveOffloadedOutput } from '../stream/historyContent'
import { hasOutputRef, withoutFileImageBytes } from '../stream/toolOutput'
import { SHELL_DESCRIPTION_REQUIRED } from '../tool/shellApproval'
import { type CellPart, childId, type Invocation, type Journal } from './parts'
import { recoverShell } from './shell'

export const unknownOutcome =
  'Execution was interrupted. Its outcome is unknown. Inspect the workspace before repeating this operation.'

function shellWait(part: CellPart) {
  const output = part.output as
    | { waitUntil?: number; status?: string }
    | undefined
  return output?.status === 'running' && typeof output.waitUntil === 'number'
}

export type ChildResult = ProgramReply | 'approval' | 'handoff'

async function completed(
  run: Invocation,
  sequence: number,
  part: CellPart,
): Promise<ChildResult> {
  if (shellWait(part)) return 'handoff'
  const full = hasOutputRef(part)
    ? await resolveOffloadedOutput(run.ctx, part)
    : part
  let value = withoutFileImageBytes(full as CellPart).output ?? null
  if (
    (part.type === SHELL_TOOL_PART_TYPE
      || part.type === SHELL_OUTPUT_TOOL_PART_TYPE)
    && value && typeof value === 'object'
  ) {
    const { term: _term, termOffset: _offset, ...compact } = value as Record<
      string,
      unknown
    >
    value = compact
  }
  return Buffer.byteLength(JSON.stringify(value)) > PROGRAM_LIMITS.payload
    ? { sequence, error: 'Tool result exceeds the program transfer limit' }
    : { sequence, value }
}

function failChild(
  journal: Journal,
  part: CellPart,
  sequence: number,
  error: string,
) {
  return journal.put({
    ...part,
    state: 'output-error',
    preliminary: false,
    errorText: error,
  })
    .then(() => ({ sequence, error }))
}

async function resumeChild(
  run: Invocation,
  journal: Journal,
  part: CellPart,
  call: ProgramCall,
): Promise<ChildResult | undefined> {
  const { sequence, name } = call
  if (part.state === 'approval-requested') return 'approval'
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
  if (part.programStarted) {
    if (name === 'shell' && await recoverShell(run, journal, part)) {
      return 'handoff'
    }
    return failChild(journal, part, sequence, unknownOutcome)
  }
  if (part.approval?.source === 'path') {
    const prepared = (run.setup.output.parts as CellPart[]).find(entry =>
      entry.toolCallId === part.toolCallId
    )
    if (prepared?.approval?.source !== 'path') return 'handoff'
  }
}

/** Commits the execution reservation before invoking any host operation. */
async function executeChild(
  run: Invocation,
  journal: Journal,
  part: CellPart,
  sequence: number,
  execute: () => unknown,
) {
  const started = {
    ...part,
    programStarted: true,
    programStartedAt: Date.now(),
  }
  await journal.put(started)
  run.signal.throwIfAborted()
  let output: unknown = await execute()
  if (output && typeof output === 'object' && Symbol.asyncIterator in output) {
    for await (const progress of output as AsyncIterable<unknown>) {
      output = progress
      await journal.put({
        ...started,
        state: 'output-available',
        output,
        preliminary: true,
      })
    }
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

export async function runChild(
  run: Invocation,
  journal: Journal,
  parent: CellPart,
  call: ProgramCall,
): Promise<ChildResult> {
  const { sequence, name } = call
  const id = childId(call, parent)
  const part = journal.byId(id)
  if (
    !part || part.programId !== parent.toolCallId
    || part.type !== 'tool-' + name
    || stableStringify(part.input) !== stableStringify(call.input)
  ) throw new Error('Workspace call identity changed')
  const resumed = await resumeChild(run, journal, part, call)
  if (resumed !== undefined) return resumed
  const runtime = run.setup.toolRuntime
  const tool = runtime?.tools[name]
  const execute = tool?.execute
  if (
    !isWorkspaceFunction(name) || !runtime?.current.names.includes(name)
    || !execute
  ) {
    return failChild(journal, part, sequence,
      'Workspace tool is no longer available')
  }

  const options: ToolExecutionOptions<unknown> = {
    toolCallId: id,
    messages: run.setup.messages,
    context: undefined,
    abortSignal: run.signal,
  }
  try {
    await runtime.assertAccess(name)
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
      })
      return 'approval'
    }
    return await executeChild(run, journal, part, sequence,
      () => execute(input, options))
  } catch (cause) {
    run.signal.throwIfAborted()
    return failChild(journal, part, sequence, extractErrorMessage(cause))
  }
}
