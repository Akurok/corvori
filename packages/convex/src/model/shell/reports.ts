import { formatOutputPage } from '@cv/core/shell/output-page'
import type { ShellReportPart, ShellToolOutput } from '@cv/core/types/tools'

import type { Doc } from '../../_generated/dataModel'
import type { MutationCtx } from '../../_generated/server'
import { SHELL_REPORT_PART_TYPE } from '../../lib/shellReport'
import { sharedSessionId } from '../../lib/subagent'
import { insertMessage } from '../messageContents'
import { getSessionWithWorkspace } from '../session/folderContext'
import { getActiveStream } from '../session/memberships'
import { reserveInvokeTurn } from '../stream/lifecycle'
import { recordDelivery } from './outputDeliveries'
import { findReference, saveTerminal } from './references'

/** Outcome delivered by a completed watcher window. */
type ShellReportResult = { output?: ShellToolOutput; errorText?: string }

/** Reports stay well under the segment split budget. */
const REPORT_MAX_CHARS = 32 * 1024

/**
 * Delivers a finished job's output to the session that started it as its own
 * `shell-report` message, then wakes the agent for actionable results.
 */
export async function deliverShellReport(
  ctx: MutationCtx,
  row: Doc<'shellJobs'>,
  result: ShellReportResult,
) {
  const session = await getSessionWithWorkspace(ctx, row.sessionId)
  if (!session) return

  const sessionId = sharedSessionId(session)
  const origin = await findReference(ctx, { sessionId, jobId: row.jobId })
  const jobNumber = origin?.number ?? result.output?.jobNumber
  const output = result.output && { ...result.output, jobNumber }
  if (output) await saveTerminal(ctx, sessionId, output)

  const report = resolveReport(row, jobNumber, { ...result, output })
  const { messageId, shouldWakeAgent } = await insertShellReport(ctx, row, report)
  if (!shouldWakeAgent) return

  if (output?.range && !result.errorText) {
    await recordDelivery(
      ctx,
      {
        sessionId: row.sessionId,
        agentId: row.agentId,
        workspaceId: session.workspace?.workspaceId ?? sessionId,
        messageId,
        version: 1,
        partId: 'shell-report',
      },
      output,
    )
  }

  // A live turn consumes the report at its end via the follow-up gate
  if (await getActiveStream(ctx, row.sessionId)) return

  const message = await ctx.db.get(messageId)
  if (!message) return

  await reserveInvokeTurn(ctx, {
    sessionId: session._id,
    boundaryMessage: message,
    invokedBy: row.invokedBy,
  })
}

function resolveReport(
  row: Doc<'shellJobs'>,
  jobNumber: number | undefined,
  { output, errorText }: ShellReportResult,
): ShellReportPart {
  const job = {
    type: SHELL_REPORT_PART_TYPE,
    jobId: row.jobId,
    command: row.command,
    ...(jobNumber !== undefined && { jobNumber }),
  } as const
  if (errorText || !output) {
    return {
      ...job,
      status: 'failed',
      text: errorText ?? 'The job produced no result.',
    }
  }
  const { status } = output
  if (status === 'lost') {
    return {
      ...job,
      status: 'lost',
      text: 'Corvori can no longer track this run. Its exit status is unknown.',
    }
  }

  const text = formatOutputPage(output)
  const stillRunning = status === 'running' || status === 'background'
  return {
    ...job,
    status: stillRunning ? 'failed' : status,
    text: (output.range ? text : truncateReport(text)) || '(no output)',
    ...(output.exitCode != null && { exitCode: output.exitCode }),
  }
}

function truncateReport(text: string): string {
  if (text.length <= REPORT_MAX_CHARS) return text
  return `${text.slice(0, REPORT_MAX_CHARS)}\n\n[Output truncated.]`
}

/** Inserts the report and marks outcomes that should stay in the transcript. */
async function insertShellReport(
  ctx: MutationCtx,
  row: Doc<'shellJobs'>,
  part: ShellReportPart,
) {
  const extra = {
    ...(row.userKilled && { userKilled: true }),
    ...(part.status === 'lost' && { shellJobLost: true }),
  }
  const shouldWakeAgent = !extra.userKilled && !extra.shellJobLost

  // Activity is synced when the woken turn completes
  const { messageId } = await insertMessage(
    ctx,
    {
      sessionId: row.sessionId,
      sender: { type: 'agent', id: row.agentId },
      role: 'user', // no 'system' because some providers complain
      status: 'done',
      ...(!shouldWakeAgent && { extra }),
    },
    [part],
  )
  return { messageId, shouldWakeAgent }
}
