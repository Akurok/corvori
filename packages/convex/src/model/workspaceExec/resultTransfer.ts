'use node'

import { EXEC_LIMITS, EXEC_RESULT_LOAD_LIMIT_ERROR, type ExecResultInfo, type ScriptCall, type ScriptRef, type ScriptReply } from '@cv/core/workspace/exec'
import { internal } from '../../_generated/api'
import type { Id } from '../../_generated/dataModel'
import { sidecarUrl } from '../sidecar'
import { sidecarRequest } from '../sidecarTransport'
import { storeTrackedToolOutput } from '../stream/engineOutput'
import type { Invocation } from './parts'

/** Reserves the batch before any of its stores can publish a result. */
export async function reserveExecStores(
  run: Invocation,
  ref: ScriptRef,
  toolCallId: string,
  calls: ScriptCall[],
) {
  const sequences = calls.filter(call => call.storeResult).map(call => call.sequence)
  if (!sequences.length) return

  run.signal.throwIfAborted()
  const reserved = await run.ctx.runMutation(internal.streams._reserveExecResults, {
    ...run.execution,
    toolCallId,
    cellId: ref.id,
    bootId: ref.bootId,
    sequences,
  })
  if (!reserved) throw new Error('Workspace turn ended')
}

/** Retries transferring a result without restarting its cell. */
export async function saveExecResult(
  run: Invocation,
  ref: ScriptRef,
  toolCallId: string,
  result: ExecResultInfo,
  sequence?: number,
) {
  const { ctx, execution, setup, signal } = run
  const args = {
    ...execution,
    ...result,
    toolCallId,
    cellId: ref.id,
    bootId: ref.bootId,
    ...(sequence !== undefined && { sequence }),
  }
  let storageId: Id<'_storage'> | undefined
  for (let attempt = 0; attempt < 2; attempt++) {
    signal.throwIfAborted()
    try {
      if (!storageId) {
        const blob = await fetchResult({ ...ref, sequence }, result.bytes, signal)
        const messageId = setup.output._id
        storageId = await storeTrackedToolOutput(ctx, {
          ...execution,
          messageId,
        }, blob)
        if (!storageId) return false
      }
      return await ctx.runMutation(internal.streams._commitExecResult, {
        ...args,
        storageId,
      })
    } catch {
      signal.throwIfAborted()
    }
  }
  return ctx.runMutation(internal.streams._commitExecResult, args)
}

async function fetchResult(
  ref: ScriptRef & { sequence?: number },
  bytes: number,
  signal: AbortSignal,
) {
  const min = ref.sequence === undefined ? EXEC_LIMITS.payload + 1 : 1
  if (
    !Number.isSafeInteger(bytes) || bytes < min
    || bytes > EXEC_LIMITS.savedResult
  ) throw new Error('Invalid saved exec result size')

  const response = await fetch(`${sidecarUrl()}/workspace/exec/result`,
    sidecarRequest({
      method: 'POST',
      signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
      body: JSON.stringify(ref),
      headers: { 'Content-Type': 'application/json' },
    }))
  if (!response.ok || !response.body) {
    await response.body?.cancel()
    throw new Error('Saved exec result is unavailable')
  }

  return readResultBody(response.body, bytes)
}

export async function storeExecResult(
  run: Invocation,
  ref: ScriptRef,
  toolCallId: string,
  { sequence, storeResult }: ScriptCall,
): Promise<ScriptReply> {
  try {
    if (!storeResult) throw new Error('Missing exec result')
    const result = await saveExecResult(run, ref, toolCallId,
      { bytes: storeResult.bytes, preview: '' }, sequence)
    if (typeof result === 'string') return { sequence, value: result }
  } catch {
    run.signal.throwIfAborted()
  }
  return { sequence, error: 'Could not save the exec result' }
}

async function readResultBody(body: ReadableStream<Uint8Array>, bytes: number) {
  const buffer = new Uint8Array(bytes)
  const reader = body.getReader()
  let offset = 0
  try {
    for (
      let chunk = await reader.read();
      !chunk.done;
      chunk = await reader.read()
    ) {
      if (offset + chunk.value.byteLength > bytes) {
        throw new Error('Saved exec result size changed')
      }
      buffer.set(chunk.value, offset)
      offset += chunk.value.byteLength
    }
  } finally {
    await reader.cancel().catch(() => {})
    reader.releaseLock()
  }
  if (offset !== bytes) throw new Error('Saved exec result size changed')
  return new Blob([buffer], { type: 'application/json' })
}

export async function loadExecResult(
  run: Invocation,
  { sequence, input, loadResult }: ScriptCall,
): Promise<ScriptReply> {
  const unavailable = { sequence, error: 'Saved exec result is unavailable' }
  if (typeof input !== 'string' || !loadResult) return unavailable
  try {
    const ref = await run.ctx.runQuery(internal.streams._savedExecResult, {
      ...run.execution,
      id: input,
    })
    if (!ref || ref.bytes > EXEC_LIMITS.savedResult) return unavailable
    if (ref.bytes > loadResult.remainingBytes) {
      return { sequence, error: EXEC_RESULT_LOAD_LIMIT_ERROR }
    }
    const blob = await run.ctx.storage.get(ref.storageId)
    if (!blob || blob.size !== ref.bytes) return unavailable
    return { sequence, resultJson: await blob.text() }
  } catch {
    run.signal.throwIfAborted()
    return unavailable
  }
}
