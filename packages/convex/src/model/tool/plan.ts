import * as ToolNames from '@cv/core/tool-names'
import { TOOL_DESCRIPTIONS } from '@cv/core/types'
import type { ShellToolOutput } from '@cv/core/types/tools'
import { systemReminder } from '@cv/core/utils/blocks'
import type { ToolSet } from 'ai'

import { internal } from '../../_generated/api'
import type { Id } from '../../_generated/dataModel'
import type { ActionCtx } from '../../_generated/server'
import { ToolError } from '../../errors'
import { isUnrestrictedAccess } from '../../lib/tool/approval'
import { modeNoteBody } from '../chat/notes'
import type { PlanToolContext } from './context'
import {
  editPlanFields,
  planModeFields,
  writePlanFields,
} from './planningFields'

export async function createWritePlanTool(context: PlanToolContext) {
  const [{ tool }, { z }] = await Promise.all([import('ai'), import('zod')])
  return tool({
    description: TOOL_DESCRIPTIONS[ToolNames.WRITE_PLAN_TOOL_NAME],
    inputSchema: z.object(writePlanFields),
    execute: async ({ content }) => {
      await context.ctx.runMutation(internal.plans._write, {
        sessionId: context.sessionId,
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
    execute: async ({ edits }) => {
      const result = await context.ctx.runMutation(internal.plans._edit, {
        sessionId: context.sessionId,
        edits,
      })
      if (!result.ok) throw new ToolError(result.error)
      return 'Plan updated.'
    },
  })
}

export async function createEnterPlanModeTool(context: PlanToolContext) {
  const [{ tool }, { z }] = await Promise.all([import('ai'), import('zod')])
  const planMode = () => isPlanMode(context.ctx, context.sessionId)

  return tool({
    description: TOOL_DESCRIPTIONS[ToolNames.ENTER_PLAN_MODE_TOOL_NAME],
    inputSchema: z.object(planModeFields),
    // Entering an already active plan mode is a no-op
    needsApproval: async () =>
      !isUnrestrictedAccess(await context.approvals?.()) && !(await planMode()),
    execute: async () => {
      if (!(await planMode())) {
        await transitionMode(context, ToolNames.ENTER_PLAN_MODE_TOOL_NAME)
      }
      // The tools only exist for a non sub-agent session that has them
      return modeNoteBody('plan', {
        planTools: true,
        subagent: false,
      }).join('\n')
    },
  })
}

export async function createExitPlanModeTool(context: PlanToolContext) {
  const [{ tool }, { z }] = await Promise.all([import('ai'), import('zod')])
  const getPlan = () =>
    context.ctx.runQuery(internal.plans._get, { sessionId: context.sessionId })

  return tool({
    description: TOOL_DESCRIPTIONS[ToolNames.EXIT_PLAN_MODE_TOOL_NAME],
    inputSchema: z.object(planModeFields),
    needsApproval: async () => {
      if (isUnrestrictedAccess(await context.approvals?.())) return false
      const plan = await getPlan()
      return !!plan?.content.trim() && plan.status !== 'approved'
    },
    execute: async () => {
      const plan = await getPlan()
      if (!plan?.content.trim()) {
        throw new ToolError(
          'No plan exists yet. Create one with write_plan first.',
        )
      }
      await transitionMode(context, ToolNames.EXIT_PLAN_MODE_TOOL_NAME)
      return `The plan was approved. Here is the approved plan:\n\n${plan.content}\n\nPlan mode is over, proceed with the implementation.`
    },
  })
}

async function transitionMode(
  context: PlanToolContext,
  toolName: typeof ToolNames.ENTER_PLAN_MODE_TOOL_NAME | typeof ToolNames.EXIT_PLAN_MODE_TOOL_NAME,
) {
  await context.ctx.runMutation(internal.plans._applyModeTransition, {
    sessionId: context.sessionId,
    toolName,
  })
}

export async function isPlanMode(
  ctx: ActionCtx,
  sessionId: Id<'sessions'>,
): Promise<boolean> {
  const mode = await ctx.runQuery(internal.sessions._getMode, { sessionId })
  return mode === 'plan'
}

const PLAN_MODE_REMINDER = systemReminder(
  'Plan mode is active, you CANNOT make any changes. ' +
    'Keep researching and refine the plan.',
)

/** Tools whose outputs skip the plan mode reminder. */
const REMINDER_EXEMPT_TOOL_NAMES = new Set([
  ToolNames.WRITE_PLAN_TOOL_NAME,
  ToolNames.EDIT_PLAN_TOOL_NAME,
  ToolNames.ENTER_PLAN_MODE_TOOL_NAME,
  ToolNames.EXIT_PLAN_MODE_TOOL_NAME,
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
      if (REMINDER_EXEMPT_TOOL_NAMES.has(name) || !execute)
        return [name, definition]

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
    typeof output === 'object' &&
    output !== null &&
    typeof (output as ShellToolOutput).text === 'string' &&
    (output as ShellToolOutput).status !== 'running'
  )
}
