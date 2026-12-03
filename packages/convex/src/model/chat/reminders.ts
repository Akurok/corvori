import { TODO_NUDGE_INTERVAL_STEPS } from '@cv/core/const'
import * as ToolNames from '@cv/core/tool-names'
import type { ReminderPrompt } from '@cv/core/types'
import { systemReminder } from '@cv/core/utils/blocks'

import type { Doc, Id } from '../../_generated/dataModel'
import type { MutationCtx } from '../../_generated/server'
import type { TodoItem } from '../../validators/todos'
import { resolveSets as resolveReminderSets } from '../reminders'
import { getState, getStepCount, patchState } from '../session/state'
import {
  formatTodoList,
  getBySession as getTodosBySession,
  hasUnresolvedTodos,
} from '../todos'
import { sessionToolNames } from '../tool/selection'
import { insertHiddenNote } from './notes'
import type { NoteSender } from './notes'
import type { MessageExtra } from './types'

type ReminderState = Record<string, number>

type ReminderSource = {
  libraryReminderIds?: string[]
}

/** Referenced library reminders first, then the agent's own. */
export function mergeReminders(
  agent: ReminderSource,
  own: ReminderPrompt[],
  libraryReminders: ReminderPrompt[],
): ReminderPrompt[] {
  const libraryById = new Map(libraryReminders.map((r) => [r.id, r]))
  const merged = new Map<string, ReminderPrompt>()

  for (const id of agent.libraryReminderIds ?? []) {
    const reminder = libraryById.get(id)
    if (reminder) merged.set(id, reminder)
  }
  for (const reminder of own) {
    merged.set(reminder.id, reminder)
  }
  return [...merged.values()]
}

/** Decides which reminders fire at the given step count. */
export function resolveDueReminders(
  reminders: ReminderPrompt[],
  state: ReminderState | undefined,
  stepCount: number,
): { due: ReminderPrompt[]; nextState: ReminderState } {
  const due: ReminderPrompt[] = []
  const nextState: ReminderState = {}

  for (const reminder of reminders) {
    if (!reminder.enabled || reminder.interval < 1) continue
    const last = state?.[reminder.id]
    if (last === undefined) {
      if (reminder.eager) due.push(reminder)
      nextState[reminder.id] = stepCount
    } else if (stepCount - last >= reminder.interval) {
      due.push(reminder)
      nextState[reminder.id] = stepCount
    } else {
      nextState[reminder.id] = last
    }
  }

  return { due, nextState }
}

/** Whether unresolved todos went stale enough to warrant a nudge. */
export function isTodoNudgeDue(
  todo: { items: TodoItem[]; stepCount: number } | null,
  stepCount: number,
  interval = TODO_NUDGE_INTERVAL_STEPS,
) {
  return (
    todo !== null &&
    hasUnresolvedTodos(todo.items) &&
    stepCount - todo.stepCount >= interval
  )
}

export function buildTodoNudgeContent(items: TodoItem[]) {
  return systemReminder(
    'Your todo list has not been updated in a while. Current todos:',
    '',
    formatTodoList(items),
  )
}

/**
 * Inserts every due reminder as a hidden done message. Call before
 * inserting the triggering message or computing a fresh context boundary.
 */
export async function injectDueReminders(
  ctx: MutationCtx,
  session: Doc<'sessions'>,
  invokerId: Id<'users'>,
  stepCount?: number,
) {
  if (!session.activeAgentId) return

  const agent = await ctx.db.get(session.activeAgentId)
  if (!agent) return

  const sender: NoteSender = {
    agent,
  }
  const currentStep = stepCount ?? (await getStepCount(ctx, session._id))

  await injectConfiguredReminders(ctx, session, invokerId, sender, currentStep)
  await injectTodoNudge(ctx, session, invokerId, sender, currentStep)
}

async function injectConfiguredReminders(
  ctx: MutationCtx,
  session: Doc<'sessions'>,
  invokerId: Id<'users'>,
  sender: NoteSender,
  stepCount: number,
) {
  const sets = await resolveReminderSets(ctx, sender.agent)
  const reminders = mergeReminders(
    sender.agent as ReminderSource,
    sets.own,
    sets.library,
  )
  const state = (await getState(ctx, session._id))?.reminderState
  if (reminders.length === 0 && !state) return

  const { due, nextState } = resolveDueReminders(reminders, state, stepCount)

  if (!sameState(state ?? {}, nextState)) {
    await patchState(ctx, session._id, { reminderState: nextState })
  }

  for (const reminder of due) {
    await insertHiddenNote(ctx, session, invokerId, sender, {
      type: 'reminder',
      role: reminder.role,
      content: systemReminder(reminder.content),
      extra: {
        id: reminder.id,
        name: reminder.name,
      } satisfies MessageExtra['reminder'],
    })
  }
}

/** Nudges the agent about a stale todo list. */
async function injectTodoNudge(
  ctx: MutationCtx,
  session: Doc<'sessions'>,
  invokerId: Id<'users'>,
  sender: NoteSender,
  stepCount: number,
) {
  // The nudge asks for write_todo/edit_todo calls, so it needs the toggle on
  const tools = await sessionToolNames(
    ctx,
    session._id,
    sender.agent,
    invokerId,
  )
  if (
    !tools.includes(ToolNames.WRITE_TODO_TOOL_NAME) ||
    !tools.includes(ToolNames.EDIT_TODO_TOOL_NAME)
  )
    return

  const todo = await getTodosBySession(ctx, session._id)
  if (!todo || !isTodoNudgeDue(todo, stepCount)) return

  await ctx.db.patch(todo._id, { stepCount })
  await insertHiddenNote(ctx, session, invokerId, sender, {
    type: 'todo',
    role: 'system',
    content: buildTodoNudgeContent(todo.items),
  })
}

function sameState(a: ReminderState, b: ReminderState) {
  const aKeys = Object.keys(a)
  return (
    aKeys.length === Object.keys(b).length &&
    aKeys.every((key) => a[key] === b[key])
  )
}
