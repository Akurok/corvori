'use node'

import { PROGRAM_LIMITS, PROGRAM_RESULT_LOAD_LIMIT_ERROR, type ProgramCall, type ProgramRef, type ProgramReply, type ProgramResultInfo } from '@cv/core/workspace/program'
import { internal } from '../../_generated/api'
import type { Id } from '../../_generated/dataModel'
import { sidecarUrl } from '../sidecar'
import { sidecarRequest } from '../sidecarTransport'
import { storeTrackedToolOutput } from '../stream/engineOutput'
import type { Invocation } from './parts'

/** Retries transferring a terminal result without restarting its cell. */
export async function saveProgramResult(
  run: Invocation,
  ref: ProgramRef,
  toolCallId: string,
  result: ProgramResultInfo,
) {
  const { ctx, execution, setup, signal } = run
  const args = {
    ...execution,
    ...result,
    toolCallId,
    cellId: ref.id,
    bootId: ref.bootId,
  }
  let storageId: Id<'_storage'> | undefined
  for (let attempt = 0; attempt < 2; attempt++) {
    signal.throwIfAborted()
    try {
      if (!storageId) {
        const blob = await fetchResult(ref, result.bytes, signal)
        const messageId = setup.output._id
        storageId = await storeTrackedToolOutput(ctx, {
          ...execution,
          messageId,
        }, blob)
        if (!storageId) return false
      }
      return await ctx.runMutation(internal.streams._commitProgramResult, {
        ...args,
        storageId,
      })
    } catch {
      signal.throwIfAborted()
    }
  }
  return ctx.runMutation(internal.streams._commitProgramResult, args)
}

async function fetchResult(
  ref: ProgramRef,
  bytes: number,
  signal: AbortSignal,
) {
  if (
    !Number.isSafeInteger(bytes) || bytes <= PROGRAM_LIMITS.payload
    || bytes > PROGRAM_LIMITS.savedResult
  ) throw new Error('Invalid saved execute result size')

  const response = await fetch(`${sidecarUrl()}/workspace/programs/result`,
    sidecarRequest({
      method: 'POST',
      signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
      body: JSON.stringify(ref),
      headers: { 'Content-Type': 'application/json' },
    }))
  if (!response.ok || !response.body) {
    await response.body?.cancel()
    throw new Error('Saved execute result is unavailable')
  }

  return readResultBody(response.body, bytes)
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
        throw new Error('Saved execute result size changed')
      }
      buffer.set(chunk.value, offset)
      offset += chunk.value.byteLength
    }
  } finally {
    await reader.cancel().catch(() => {})
    reader.releaseLock()
  }
  if (offset !== bytes) throw new Error('Saved execute result size changed')
  return new Blob([buffer], { type: 'application/json' })
}

export async function loadProgramResult(
  run: Invocation,
  { sequence, input, loadResult }: ProgramCall,
): Promise<ProgramReply> {
  const unavailable = { sequence, error: 'Saved execute result is unavailable' }
  if (typeof input !== 'string' || !loadResult) return unavailable
  try {
    const ref = await run.ctx.runQuery(internal.streams._savedProgramResult, {
      ...run.execution,
      id: input,
    })
    if (!ref || ref.bytes > PROGRAM_LIMITS.savedResult) return unavailable
    if (ref.bytes > loadResult.remainingBytes) {
      return { sequence, error: PROGRAM_RESULT_LOAD_LIMIT_ERROR }
    }
    const blob = await run.ctx.storage.get(ref.storageId)
    if (!blob || blob.size !== ref.bytes) return unavailable
    return { sequence, resultJson: await blob.text() }
  } catch {
    run.signal.throwIfAborted()
    return unavailable
  }
}
