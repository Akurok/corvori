import * as ToolNames from '@cv/core/tool-names'
import { TOOL_DESCRIPTIONS } from '@cv/core/types'

import { taskFields } from './collaborationFields'

export async function createSendMessageTool() {
  const [{ tool }, { z }] = await Promise.all([import('ai'), import('zod')])

  return tool({
    description: TOOL_DESCRIPTIONS[ToolNames.SEND_MESSAGE_TOOL_NAME],
    inputSchema: z.object({
      task: z.string().trim().min(1).describe('Exact assigned task name'),
      message: z.string().trim().min(1),
    }),
  })
}

/**
 * Delegates a task to a spawnable sub-agent. The engine spawns a hidden
 * background child session and settles the tool part with a started
 * acknowledgment, and the child's report arrives later as its own
 * message in the parent session (see model/stream/subagents.ts).
 */
export async function createTaskTool(roster: string, documentDelegation = false) {
  const [{ tool }, { z }] = await Promise.all([import('ai'), import('zod')])

  return tool({
    description: `${
      TOOL_DESCRIPTIONS[ToolNames.TASK_TOOL_NAME]
    }\n\nAvailable agents:\n${roster}`,
    inputSchema: z.object(documentDelegation
      ? {
        ...taskFields,
        document_ids: z.array(z.string()).min(1).max(10).optional(),
        capture: z.boolean().optional(),
      }
      : taskFields),
  })
}
