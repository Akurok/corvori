'use node'

import { type BrowserCommand, type BrowserObservation, browserOrigin, browserSite, browserToolSchema } from '@cv/core/browser'
import { BROWSER_TOOL_NAME } from '@cv/core/tool-names'
import { TOOL_DESCRIPTIONS } from '@cv/core/types/tool-descriptions'
import type { Tool, ToolSet } from 'ai'
import { z } from 'zod'
import { ToolError } from '../../errors'
import { postSidecar } from '../sidecar'
import type { WorkspaceToolContext } from './context'

type Reference = { id: string }

async function authorize(
  context: WorkspaceToolContext,
  input: BrowserCommand,
  id: string,
) {
  const read = ['inspect', 'errors', 'screenshot', 'list'].includes(input.action)
  if (!read && await context.isPlanMode?.()) {
    throw new ToolError('Only inspection is available in plan mode.')
  }
  const sites = (await context.approvals?.())?.sites ?? []
  if (input.action !== 'navigate' && input.action !== 'open') {
    return { sites, once: false }
  }

  const origin = browserOrigin(input)
  if (!origin) throw new ToolError('Supply an HTTP or HTTPS address.')
  if (sites.includes(browserSite(origin))) return { sites, once: false }
  const once = await context.manuallyApproved?.({ id, name: BROWSER_TOOL_NAME, input })
  if (!once) throw new ToolError('Browser navigation requires approval.')

  return { sites, once }
}

export async function createBrowserTool(
  context: WorkspaceToolContext,
  actor?: { invokedBy?: string; agentId?: string },
) {
  const { tool } = await import('ai')
  return tool({
    description: TOOL_DESCRIPTIONS[BROWSER_TOOL_NAME],
    inputSchema: browserToolSchema,
    needsApproval: async (input, { toolCallId }) => {
      if (input.action !== 'navigate' && input.action !== 'open') return false
      const origin = browserOrigin(input)
      const needed = !!origin
        && !(await context.approvals?.())?.sites?.includes(browserSite(origin))
      if (
        needed && input.action === 'navigate' && context.messageId && actor?.invokedBy
        && actor.agentId
      ) {
        await postSidecar('/browser/prepare', {
          sessionId: context.sessionId,
          owner: context.messageId,
          userId: actor.invokedBy,
          agentId: actor.agentId,
          input,
          toolCallId,
        })
      }
      return needed
    },
    execute: async (input, { toolCallId, abortSignal }) => {
      const policy = await authorize(context, input, toolCallId)
      if (!context.messageId || !actor?.invokedBy || !actor.agentId) {
        throw new ToolError('Browser requires an active message.')
      }
      return postSidecar<Reference>('/browser/agent', {
        sessionId: context.sessionId,
        owner: context.messageId,
        userId: actor.invokedBy,
        agentId: actor.agentId,
        input,
        toolCallId,
        ...policy,
      }, abortSignal)
    },
  })
}

/** Only hydrate observations for the active turn. Shared history stores an opaque ID. */
export function browserHistoryTools(
  turn: { sessionId: string; agentId: string; owner?: string },
  omitMedia?: boolean,
): ToolSet {
  const tool: Tool<BrowserCommand, Reference> = {
    inputSchema: browserToolSchema,
    outputSchema: z.object({ id: z.string() }),
    toModelOutput: async ({ output }) => {
      const result = turn.owner && output?.id
        ? await postSidecar<BrowserObservation | null>('/browser/result', {
          ...turn,
          key: output.id,
        }).catch(() => null)
        : null
      if (!result) {
        return {
          type: 'text',
          value: 'Browser observation expired. Inspect again if needed.',
        }
      }
      if (!result.image || omitMedia) return { type: 'text', value: result.text }
      return {
        type: 'content',
        value: [
          { type: 'text', text: result.text },
          {
            type: 'file',
            data: { type: 'data', data: result.image },
            mediaType: 'image/jpeg',
          },
        ],
      }
    },
  }
  return { [BROWSER_TOOL_NAME]: tool }
}
