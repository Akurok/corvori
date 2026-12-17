import { getDescription } from '@cv/core/approval-presentation'
import { MAX_NOTIFICATION_PREVIEW_CHARS } from '@cv/core/limits'
import { shellRetry } from '@cv/core/shell/retry'
import { SHELL_TOOL_NAME } from '@cv/core/tool-names'

import type { Id } from '../../_generated/dataModel'

/** Snapshots the agent's description and whether approval bypasses the sandbox. */
export function approvalPreview(
  sessionId: Id<'sessions'>,
  part: { type: string; input?: unknown },
) {
  const shell = part.type === `tool-${SHELL_TOOL_NAME}`
  const description = getDescription(part.input, shell ? 'desc' : 'description')
  return {
    sessionId,
    description: description?.slice(0, MAX_NOTIFICATION_PREVIEW_CHARS),
    outsideSandbox: shell && Boolean(shellRetry(part.input)),
  }
}
