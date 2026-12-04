'use node'

import * as ToolNames from '@cv/core/tool-names'
import type { ProgramCall } from '@cv/core/workspace/program'
import type { UIMessage } from 'ai'
import { internal } from '../../_generated/api'
import type { Id } from '../../_generated/dataModel'
import type { ActionCtx } from '../../_generated/server'
import type { StreamExecutionArgs } from '../../validators/streams'
import { attachApprovalPreviews } from '../stream/engineApproval'
import { offloadToolOutputs } from '../stream/engineOutput'
import type { PreparedStreamStep } from '../stream/engineSetup'
import { patchMessage } from '../stream/engineStep'

export type Invocation = {
  ctx: ActionCtx
  execution: StreamExecutionArgs
  setup: PreparedStreamStep
  signal: AbortSignal
}

export type CellPart = {
  type: string
  state?: string
  toolCallId?: string
  input?: unknown
  output?: unknown
  errorText?: string
  programId?: string
  programInterrupted?: boolean
  programResultNumber?: number
  outputRef?: Id<'_storage'>
  cellId?: string
  bootId?: string
  programDelivered?: boolean
  programWaitingForInput?: boolean
  programYieldQueued?: boolean
  programTaskPending?: boolean
  sleepUntil?: number
  mcpOperationId?: Id<'mcpOperations'>
  programStartedAt?: number
  programStarted?: boolean
  preliminary?: boolean
  approval?: {
    id: string
    approved?: boolean
    source?: string
    reason?: string
    note?: string
  }
}

export function childId(call: ProgramCall, parent: CellPart) {
  return `${parent.toolCallId}/workspace/${call.sequence}`
}

/** Serializes snapshots; child tools may stream or settle concurrently. */
export function programJournal(run: Invocation, parent: CellPart) {
  const parts: CellPart[] = [...run.setup.output.parts] as CellPart[]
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
  function put(part: CellPart) {
    const index = parts.findIndex(item => item.toolCallId === part.toolCallId)
    if (index < 0) throw new Error('Workspace call was never reserved')
    parts[index] = part
    return save()
  }
  async function requestApproval(part: CellPart) {
    const [preview] = await attachApprovalPreviews(run.ctx, run.setup,
      [part] as UIMessage['parts'])
    await put(preview as CellPart)
  }
  function reserve(calls: ProgramCall[]) {
    const fresh = calls.filter(call => !byId(childId(call, parent)))
    if (!fresh.length) return
    const next = parts.reduce(
      (last, item, index) =>
        item.toolCallId === parent.toolCallId
          || item.programId === parent.toolCallId
          ? index + 1
          : last,
      0,
    )
    parts.splice(next, 0, ...fresh.map(call => ({
      type: 'tool-' + call.name,
      toolCallId: childId(call, parent),
      programId: parent.toolCallId,
      input: call.input,
      state:
        [
          ToolNames.ASK_TOOL_NAME,
          ToolNames.SLEEP_TOOL_NAME,
          ToolNames.TASK_TOOL_NAME,
          ToolNames.YIELD_TOOL_NAME,
        ].includes(call.name)
          ? 'input-streaming'
          : 'input-available',
    })))
    return save()
  }
  async function refreshReviews() {
    const answered = await run.ctx.runQuery(internal.streams._programDecisions,
      run.execution)
    let changed = false
    for (const part of answered) {
      const current = byId(part.toolCallId)
      if (
        current?.programId === parent.toolCallId
        && (current?.state === 'approval-requested'
          || (current?.programWaitingForInput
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
export type Journal = ReturnType<typeof programJournal>
