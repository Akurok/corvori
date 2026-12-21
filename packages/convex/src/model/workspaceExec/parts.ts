'use node'

import * as ToolNames from '@cv/core/tool-names'
import type { ScriptCall } from '@cv/core/workspace/exec'
import type { UIMessage } from 'ai'
import { internal } from '../../_generated/api'
import type { Id } from '../../_generated/dataModel'
import type { ActionCtx } from '../../_generated/server'
import type { StreamExecutionArgs } from '../../validators/streams'
import { attachApprovalPreviews } from '../stream/engineApproval'
import { offloadToolOutputs } from '../stream/engineOutput'
import type { PreparedStreamStep } from '../stream/engineSetup'
import { patchMessage } from '../stream/engineStep'
import type { StoredExecResult } from './resultRefs'

export type Invocation = {
  ctx: ActionCtx
  execution: StreamExecutionArgs
  setup: PreparedStreamStep
  signal: AbortSignal
  structured: boolean
}

export type ScriptPart = {
  type: string
  state?: string
  toolCallId?: string
  input?: unknown
  output?: unknown
  errorText?: string
  scriptId?: string
  scriptInterrupted?: boolean
  execResultNumber?: number
  storedExecResults?: StoredExecResult[]
  outputRef?: Id<'_storage'>
  cellId?: string
  bootId?: string
  scriptDelivered?: boolean
  scriptWaitingForInput?: boolean
  scriptYieldQueued?: boolean
  scriptTaskPending?: boolean
  sleepUntil?: number
  mcpOperationId?: Id<'mcpOperations'>
  scriptStartedAt?: number
  scriptStarted?: boolean
  preliminary?: boolean
  approval?: {
    id: string
    approved?: boolean
    source?: string
    reason?: string
    note?: string
  }
}

export function childId(call: ScriptCall, parent: ScriptPart) {
  return `${parent.toolCallId}/workspace/${call.sequence}`
}

type ChildTarget = { name: string } | { errorText: string }

/** Serializes snapshots; child tools may stream or settle concurrently. */
export function scriptJournal(run: Invocation, parent: ScriptPart) {
  const parts: ScriptPart[] = [...run.setup.output.parts] as ScriptPart[]
  const cache = new Map<string, unknown>()
  let queued = Promise.resolve()
  const byId = (id: string) => parts.find(part => part.toolCallId === id)
  function save() {
    const snapshot = parts.slice() as UIMessage['parts']
    queued = queued.then(async () => {
      run.signal.throwIfAborted()
      const compact = await offloadToolOutputs(run.ctx, snapshot, cache,
        run.execution, run.setup.output._id)
      if (!await patchMessage(run.ctx, run.execution, compact)) {
        throw new Error('Workspace turn ended')
      }
    })
    return queued
  }
  function put(part: ScriptPart) {
    const index = parts.findIndex(item => item.toolCallId === part.toolCallId)
    if (index < 0) throw new Error('Workspace call was never reserved')
    parts[index] = part
    return save()
  }
  async function requestApproval(
    part: ScriptPart,
    runtime: PreparedStreamStep['toolRuntime'],
  ) {
    const [preview] = await attachApprovalPreviews(run.ctx, run.setup,
      [part] as UIMessage['parts'], runtime)
    await put(preview as ScriptPart)
  }
  function reserve(
    calls: ScriptCall[],
    resolveTarget: (alias: string) => ChildTarget,
  ) {
    if (!calls.length) return
    const next = parts.reduce(
      (last, item, index) =>
        item.toolCallId === parent.toolCallId
          || item.scriptId === parent.toolCallId
          ? index + 1
          : last,
      0,
    )
    parts.splice(next, 0,
      ...calls.map(call => reservedChild(call, parent, resolveTarget(call.name))))
    return save()
  }
  async function refreshReviews() {
    const answered = await run.ctx.runQuery(
      internal.streams._execScriptDecisions,
      run.execution,
    )
    let changed = false
    for (const part of answered) {
      const current = byId(part.toolCallId)
      if (
        current?.scriptId === parent.toolCallId
        && (current?.state === 'approval-requested'
          || (current?.scriptWaitingForInput
            && current.state === 'input-available'))
      ) {
        parts[parts.indexOf(current)] = part
        changed = true
      }
    }
    return changed
  }
  return { byId, put, reserve, requestApproval, refreshReviews, parts, save }
}
export type Journal = ReturnType<typeof scriptJournal>

function reservedChild(
  call: ScriptCall,
  parent: ScriptPart,
  target: ChildTarget,
): ScriptPart {
  const name = 'name' in target ? target.name : call.name
  const part = {
    type: 'tool-' + name,
    toolCallId: childId(call, parent),
    scriptId: parent.toolCallId,
    input: call.input,
  }
  if ('errorText' in target) {
    return {
      ...part,
      state: 'output-error',
      errorText: target.errorText,
    }
  }
  const waitsForUser = [
    ToolNames.ASK_TOOL_NAME,
    ToolNames.SLEEP_TOOL_NAME,
    ToolNames.TASK_TOOL_NAME,
    ToolNames.SEND_MESSAGE_TOOL_NAME,
    ToolNames.YIELD_TOOL_NAME,
  ].some(tool => tool === name)
  return {
    ...part,
    state: waitsForUser ? 'input-streaming' : 'input-available',
  }
}
