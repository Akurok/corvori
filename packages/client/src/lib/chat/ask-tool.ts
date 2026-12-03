import { api } from '@cv/convex/_generated/api'
import * as ToolNames from '@cv/core/tool-names'
import type { AgentQuestion, AskToolInput, AskToolOutput, UserAnswerDraft } from '@cv/core/types'
import { deriveAskToolOutput, hasPendingQuestions } from '@cv/core/utils/ask'
import { hasPendingToolApprovals } from '@cv/core/utils/tool-parts'
import type { ToolUIPart } from 'ai'
import type { OptimisticLocalStore } from 'convex/browser'
import type { FunctionArgs } from 'convex/server'

import type { AnswerDraft } from './question-draft-store'

type AnswerQuestionsArgs = FunctionArgs<typeof api.chat.answerQuestions>

export type AskPart = ToolUIPart & {
  type: typeof ToolNames.ASK_TOOL_PART_TYPE
  state: 'input-available'
  input: AskToolInput
}

/** Narrows a message part to an unanswered question. */
export function isPendingQuestion(part: unknown): part is AskPart {
  const typed = part as { type?: unknown; state?: unknown }
  return typed?.type === ToolNames.ASK_TOOL_PART_TYPE && typed.state === 'input-available'
}

/** Hydrates answer state while discarding stale option indices. */
export function initialAnswers(
  questions: AgentQuestion[],
  saved: AnswerDraft[] | undefined,
): AnswerDraft[] {
  return questions.map((question, index) => {
    const value = saved?.[index]
    const selected = validSelectedOptions(
      question,
      value?.selectedOptionIndices,
    )
    return {
      selectedOptionIndices: selected,
      customAnswer: value?.customAnswer ?? '',
      note: value?.note ?? '',
      skipped: value?.skipped === true,
    }
  })
}

/** Immutably updates one answer without coupling state logic to React. */
export function updateAnswer(
  answers: AnswerDraft[],
  index: number,
  update: (answer: AnswerDraft) => AnswerDraft,
) {
  return answers.map((answer, at) => (at === index ? update(answer) : answer))
}

/** Whether a question has an answer or was explicitly skipped. */
export function isAnswerComplete(answer: AnswerDraft) {
  return (
    answer.skipped
    || answer.selectedOptionIndices.length > 0
    || Boolean(answer.customAnswer.trim())
  )
}

/** Converts local picker state into the compact mutation payload. */
export function toAnswerDrafts(answers: AnswerDraft[]): UserAnswerDraft[] {
  return answers.map((answer, questionIndex) => ({
    questionIndex,
    ...(answer.skipped
      ? { skipped: true }
      : answer.selectedOptionIndices.length === 0
      ? { customAnswer: answer.customAnswer.trim() }
      : {
        selectedOptionIndices: answer.selectedOptionIndices,
        ...(answer.note.trim() && { note: answer.note.trim() }),
      }),
  }))
}

/** Toggles one option according to the question's selection mode. */
export function toggleAnswerOption(
  answer: AnswerDraft,
  optionIndex: number,
  multiple: boolean,
): AnswerDraft {
  const selected = new Set(answer.selectedOptionIndices)
  if (selected.has(optionIndex)) selected.delete(optionIndex)
  else if (multiple) selected.add(optionIndex)
  else {
    return { ...answer, skipped: false, selectedOptionIndices: [optionIndex] }
  }

  return {
    ...answer,
    skipped: false,
    selectedOptionIndices: [...selected].sort((a, b) => a - b),
  }
}

/** Keeps restored navigation within the current request's bounds. */
export function clampQuestionIndex(index: number, length: number) {
  if (!Number.isInteger(index) || length <= 0) return 0
  return Math.max(0, Math.min(index, length - 1))
}

/** Labels a streamed question block without exposing an incomplete count. */
export function askBlockLabel(
  state: string,
  count: number,
  output?: AskToolOutput,
) {
  if (output?.aborted) return 'Questions aborted'
  if (output) return questionCountLabel('Answered', count)
  if (state === 'input-available') return questionCountLabel('Asked', count)
  return 'Asking questions…'
}

/** Mirrors a successful answer locally until query arrives. */
export function optimisticallyAnswer(
  store: OptimisticLocalStore,
  args: AnswerQuestionsArgs,
  answeredBy: string,
) {
  const stream = store.getQuery(api.chat.getActiveStream, {
    sessionId: args.sessionId,
  })
  if (
    !stream
    || (stream.status !== 'awaiting_input' && !stream.programInputPending)
  ) return

  let pendingQuestions = false
  let pendingApproval = false
  for (const { args: queryArgs, value } of store.getAllQueries(
    api.chat.messagesWindow,
  )) {
    if (!value || queryArgs.sessionId !== args.sessionId) continue
    const page = value.page.map((message) => {
      if (message._id !== stream.processingMessageId) return message
      return {
        ...message,
        segments: message.segments.map((segment) => ({
          ...segment,
          parts: segment.parts.map((part) =>
            optimisticPart(part, args, answeredBy)
          ),
        })),
      }
    })
    store.setQuery(api.chat.messagesWindow, queryArgs, { ...value, page })

    const target = page.find(({ _id }) => _id === stream.processingMessageId)
    const parts = target?.segments.flatMap(({ parts }) => parts) ?? []
    pendingQuestions ||= hasPendingQuestions(parts)
    pendingApproval ||= hasPendingToolApprovals(parts)
  }

  store.setQuery(
    api.chat.getActiveStream,
    { sessionId: args.sessionId },
    {
      ...stream,
      programInputPending: stream.programInputPending && pendingQuestions
        ? true
        : undefined,
      status: stream.status !== 'awaiting_input'
        ? stream.status
        : pendingQuestions
        ? 'awaiting_input'
        : pendingApproval
        ? 'awaiting_approval'
        : 'pending',
    },
  )
}

function optimisticPart(
  part: unknown,
  args: AnswerQuestionsArgs,
  answeredBy: string,
): unknown {
  if (!isPendingQuestion(part) || part.toolCallId !== args.toolCallId) {
    return part
  }

  const output = deriveAskToolOutput(part.input, args.answers, answeredBy)
  return { ...part, state: 'output-available', output }
}

/** Keeps only unique in-range selections supported by this question. */
function validSelectedOptions(
  question: AgentQuestion,
  selected: number[] | undefined,
) {
  if (!Array.isArray(selected)) return []
  const valid = [...new Set(selected)].filter(
    (index) => Number.isInteger(index) && question.options[index],
  )
  return question.multiple ? valid : valid.slice(0, 1)
}

function questionCountLabel(prefix: string, count: number) {
  return `${prefix} ${count} ${count === 1 ? 'question' : 'questions'}`
}
