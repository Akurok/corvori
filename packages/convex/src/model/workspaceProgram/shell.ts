'use node'

import { internal } from '../../_generated/api'
import { shellWaitSeconds } from '../tool/shellTimedWait'
import type { CellPart, Invocation, Journal } from './parts'

export function savedShell(run: Invocation, part: CellPart) {
  return part.toolCallId
    ? run.ctx.runQuery(internal.shellJobs._launchedShell, {
      ...run.execution,
      toolCallId: part.toolCallId,
    })
    : null
}

/** Resumes the existing wait from its durable job reference without issuing another command. */
export async function recoverShell(
  run: Invocation,
  journal: Journal,
  part: CellPart,
) {
  const job = await savedShell(run, part)
  if (!job) return false
  const previous = part.output as {
    waitUntil?: number
    term?: string
    termOffset?: number
  } | undefined
  const input = part.input as { wait_seconds?: number }
  const waitUntil = previous?.waitUntil
    ?? (part.programStartedAt ?? Date.now())
      + shellWaitSeconds(input.wait_seconds) * 1000
  await journal.put({
    ...part,
    state: 'output-available',
    preliminary: false,
    output: {
      jobId: job.jobId,
      jobNumber: job.jobNumber,
      status: 'running',
      waitUntil,
      exitCode: null,
      text: '',
      term: previous?.term ?? '',
      termOffset: previous?.termOffset ?? 0,
    },
  })
  return true
}
