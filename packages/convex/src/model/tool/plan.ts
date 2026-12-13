import * as ToolNames from '@cv/core/tool-names'
import { TOOL_DESCRIPTIONS } from '@cv/core/types'
import type { ShellToolOutput } from '@cv/core/types/tools'
import { systemReminder } from '@cv/core/utils/blocks'
import type { ToolSet } from 'ai'

import { internal } from '../../_generated/api'
import type { Id } from '../../_generated/dataModel'
import type { ActionCtx } from '../../_generated/server'
import { ToolError } from '../../errors'
import type { PlanToolContext } from './context'
import { editPlanFields, writePlanFields } from './planningFields'

export async function createWritePlanTool(context: PlanToolContext) {
  const [{ tool }, { z }] = await Promise.all([import('ai'), import('zod')])
  return tool({
    description: TOOL_DESCRIPTIONS[ToolNames.WRITE_PLAN_TOOL_NAME],
    inputSchema: z.object(writePlanFields),
    execute: async ({ content }, { toolCallId }) => {
      await context.ctx.runMutation(internal.plans._writePresentation, {
        ...requireExecution(context),
        toolCallId,
        content,
      })
      return 'Plan saved.'
    },
  })
}

export async function createEditPlanTool(context: PlanToolContext) {
  const [{ tool }, { z }] = await Promise.all([import('ai'), import('zod')])
  return tool({
    description: TOOL_DESCRIPTIONS[ToolNames.EDIT_PLAN_TOOL_NAME],
    inputSchema: z.object(editPlanFields),
    execute: async ({ edits }, { toolCallId }) => {
      await context.ctx.runMutation(internal.plans._editPresentation, {
        ...requireExecution(context),
        toolCallId,
        edits,
      })
      return 'Plan updated.'
    },
  })
}

function requireExecution(context: PlanToolContext) {
  if (!context.execution) throw new ToolError('Plan updates must run through exec')
  return context.execution
}

export async function isPlanMode(
  ctx: ActionCtx,
  sessionId: Id<'sessions'>,
): Promise<boolean> {
  const mode = await ctx.runQuery(internal.sessions._getMode, { sessionId })
  return mode === 'plan'
}

const PLAN_MODE_REMINDER = systemReminder(
  'Plan mode is active, you CANNOT make any changes. '
    + 'Keep researching and refine the plan.',
)

/** Tools whose outputs skip the plan mode reminder. */
const REMINDER_EXEMPT_TOOL_NAMES = new Set([
  ToolNames.WRITE_PLAN_TOOL_NAME,
  ToolNames.EDIT_PLAN_TOOL_NAME,
  ToolNames.WRITE_TODO_TOOL_NAME,
  ToolNames.EDIT_TODO_TOOL_NAME,
])

/** Adds the plan mode reminder to tool outputs by wrapping `execute`. */
export function withPlanModeReminders(
  tools: ToolSet,
  context?: PlanToolContext,
): ToolSet {
  if (!context) return tools
  const planMode = () => isPlanMode(context.ctx, context.sessionId)

  return Object.fromEntries(
    Object.entries(tools).map(([name, definition]) => {
      const execute = definition.execute
      if (REMINDER_EXEMPT_TOOL_NAMES.has(name) || !execute) {
        return [name, definition]
      }

      // Streaming tools (shell) must return their async iterable
      // synchronously for the AI SDK to properly handle them
      const decorated = ((input, executionOptions) => {
        const result = execute(input, executionOptions)
        return isAsyncIterable(result)
          ? withReminderOnFinalOutput(result, planMode)
          : withReminderOnOutput(result, planMode)
      }) as typeof execute

      return [name, { ...definition, execute: decorated }]
    }),
  )
}

type PlanModeCheck = () => Promise<boolean>

async function withReminderOnOutput(
  result: unknown,
  planMode: PlanModeCheck,
): Promise<unknown> {
  const output = await result
  if (typeof output !== 'string' || !(await planMode())) return output
  return `${output}\n\n${PLAN_MODE_REMINDER}`
}

/** Adds the plan reminder on the final shell output. */
async function* withReminderOnFinalOutput(
  outputs: AsyncIterable<unknown>,
  planMode: PlanModeCheck,
): AsyncGenerator<unknown> {
  for await (const output of outputs) {
    yield isFinalShellOutput(output) && (await planMode())
      ? { ...output, text: `${output.text}\n\n${PLAN_MODE_REMINDER}` }
      : output
  }
}

function isAsyncIterable(value: unknown): value is AsyncIterable<unknown> {
  return (
    typeof value === 'object' && value !== null && Symbol.asyncIterator in value
  )
}

function isFinalShellOutput(output: unknown): output is ShellToolOutput {
  return (
    typeof output === 'object'
    && output !== null
    && typeof (output as ShellToolOutput).text === 'string'
    && (output as ShellToolOutput).status !== 'running'
  )
}
