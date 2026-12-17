import { evaluateRequest, type EvaluationReply, type EvaluationRequest } from '@cv/core/interpreter/request'
import { parentPort } from 'node:worker_threads'

import { createFileExistsHelper, createFileHelper } from './file-helper'
import { requestShell } from './shell-bridge'

export type EvalWorkerPayload = EvaluationRequest & {
  shellEnabled?: boolean
  authorizedAgentDir?: string
  authorizedSessionDir?: string
  authorizedWorkDir?: string
  authorizedWorkDirs?: string[]
}

export type EvalWorkerJob = {
  id: number
  payload: EvalWorkerPayload
}

export type EvalWorkerReply = {
  type: 'reply'
  id: number
  reply: EvaluationReply
}

parentPort?.on('message', async ({ id, payload }: EvalWorkerJob) => {
  try {
    const result = await evaluateRequest(payload, {
      shell: payload.shellEnabled ? requestShell : undefined,
      readFile: createFileHelper(
        payload.authorizedWorkDir,
        payload.authorizedWorkDirs,
        payload.authorizedAgentDir,
        payload.authorizedSessionDir,
      ),
      fileExists: createFileExistsHelper(
        payload.authorizedWorkDir,
        payload.authorizedWorkDirs,
        payload.authorizedAgentDir,
        payload.authorizedSessionDir,
      ),
    })
    parentPort?.postMessage({
      type: 'reply',
      id,
      reply: { ok: true, result },
    } satisfies EvalWorkerReply)
  } catch {
    parentPort?.postMessage({
      type: 'reply',
      id,
      reply: {
        ok: false,
        error: 'Dynamic JavaScript failed or exceeded its resource limit',
      },
    } satisfies EvalWorkerReply)
  }
})
