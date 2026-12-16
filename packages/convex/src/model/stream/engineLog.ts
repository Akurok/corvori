'use node'

import { internal } from '../../_generated/api'
import type { ActionCtx } from '../../_generated/server'
import type { StreamExecutionArgs } from '../../validators/streams'
import { serializePayloadLog } from './payloadLog'

export type SessionRequestLog = {
  request?: Record<string, unknown>
  response?: unknown
}

export async function storeSessionLogBody(ctx: ActionCtx, body: string) {
  return ctx.storage.store(new Blob([body], { type: 'application/json' }))
}

export function buildSessionLogBody({
  requestBody,
  responseBody,
}: {
  requestBody?: string
  responseBody?: string
}) {
  return JSON.stringify({ requestBody, responseBody })
}

export async function patchSessionLogBody(
  ctx: ActionCtx,
  {
    body,
    execution,
  }: {
    body: string
    execution: StreamExecutionArgs
  },
) {
  const storageId = await storeSessionLogBody(ctx, body)
  try {
    await ctx.runMutation(internal.streams._saveLog, {
      ...execution,
      storageId,
    })
  } catch (err) {
    await ctx.storage.delete(storageId).catch(() => {})
    throw err
  }
}

/** Uploads the captured request/response log blob without mutating the DB yet. */
export async function uploadSessionLog(
  ctx: ActionCtx,
  requestLog: SessionRequestLog,
) {
  const { request, response } = requestLog
  if (!request) return undefined
  requestLog.request = undefined
  requestLog.response = undefined

  try {
    const body = buildSessionLogBody({
      requestBody: serializePayloadLog(request),
      responseBody: response !== undefined
        ? serializePayloadLog(response)
        : undefined,
    })
    return await storeSessionLogBody(ctx, body)
  } catch {
    console.warn('Could not write provider payload log')
    return undefined
  }
}

/** Persists the latest captured request/response log once without blocking inference. */
export async function saveSessionLog(
  ctx: ActionCtx,
  execution: StreamExecutionArgs,
  requestLog: SessionRequestLog,
) {
  const storageId = await uploadSessionLog(ctx, requestLog)
  if (!storageId) return

  try {
    await ctx.runMutation(internal.streams._saveLog, {
      ...execution,
      storageId,
    })
  } catch {
    await ctx.storage.delete(storageId).catch(() => {})
    console.warn('Could not write provider payload log')
  }
}
