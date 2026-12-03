import * as ToolNames from '@cv/core/tool-names'
import { TOOL_DESCRIPTIONS } from '@cv/core/types/tool-descriptions'
import { z } from 'zod'

const MAX_SLEEP_SECONDS = 300

export const sleepInput = z.strictObject({
  seconds: z.number().int().min(1).max(MAX_SLEEP_SECONDS),
})

/** Builds the timer tool whose result is settled by the stream engine. */
export async function createSleepTool() {
  const { tool } = await import('ai')
  return tool({
    description: TOOL_DESCRIPTIONS[ToolNames.SLEEP_TOOL_NAME],
    inputSchema: sleepInput,
    outputSchema: z.object({ wakeAt: z.number() }),
  })
}
