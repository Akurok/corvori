import { approvalSummary, getDescription } from '@cv/core/approval-presentation'
import { MAX_NOTIFICATION_PREVIEW_CHARS } from '@cv/core/limits'
import { requestsHostShell } from '@cv/core/shell/access-request'
import { SHELL_TOOL_NAME } from '@cv/core/tool-names'

import type { Id } from '../../_generated/dataModel'

/** Snapshots the agent's description for the approval notification. */
export function approvalPreview(
  sessionId: Id<'sessions'>,
  part: { type: string; input?: unknown; approvalHostReview?: { cwd: string } },
) {
  const shell = part.type === `tool-${SHELL_TOOL_NAME}`
  const description = shell && requestsHostShell(part.input)
    ? approvalSummary(SHELL_TOOL_NAME, part.input, part.approvalHostReview?.cwd)
    : getDescription(part.input, shell ? 'desc' : 'description')
  return {
    sessionId,
    description: description?.slice(0, MAX_NOTIFICATION_PREVIEW_CHARS),
  }
}
