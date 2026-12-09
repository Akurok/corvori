import { VISUALIZE_TOOL_NAME } from '@cv/core/tool-names'
import { TOOL_DESCRIPTIONS } from '@cv/core/types/tool-descriptions'
import { visualizeInput } from '@cv/core/types/visualize'

/** Publishes the validated input in the tool's own transcript part. */
export async function createVisualizeTool() {
  const { tool } = await import('ai')
  return tool({
    description: TOOL_DESCRIPTIONS[VISUALIZE_TOOL_NAME],
    inputSchema: visualizeInput,
    execute: async () => ({ published: true }),
  })
}
