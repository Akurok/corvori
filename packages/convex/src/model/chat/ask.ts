import * as ToolNames from '@cv/core/tool-names'
import { MAX_ASK_OPTION_DESCRIPTION_CHARS, MAX_ASK_OPTION_LABEL_CHARS, MAX_ASK_OPTIONS, MAX_ASK_QUESTION_CHARS, MAX_ASK_QUESTIONS, MAX_ASK_RESPONSE_CHARS } from '@cv/core/limits'
import type { AgentQuestion, AskToolInput, AskToolOutput, UserAnswerDraft } from '@cv/core/types'
import { deriveAskToolOutput, isPendingAskPart } from '@cv/core/utils/ask'
import { toDisplayName } from '@cv/core/utils/names'

import { error } from '../../errors'
import type { AuthMutationCtx } from '../../functions'
import type { AnswerQuestionsArgs } from '../../validators/messages'
import { getProcessingSegmentRow, patchSegmentParts } from '../messageContents'
import { settleRequest } from '../notifications/requests'
import * as Memberships from '../session/memberships'
import { getByOwnerId as getSettingsByOwnerId } from '../settings'
import { resumeIfSettled } from '../stream/subagents'
import { sessionToolNames } from '../tool/selection'
import { isPendingProgramQuestion } from '../workspaceProgram/approval'

/** Answers one pending client-executed Q&A call and resumes when possible. */
export async function answerQuestions(
  ctx: AuthMutationCtx,
  args: AnswerQuestionsArgs,
) {
  await Memberships.requireMember(ctx, args.sessionId, ctx.userId)

  const stream = await Memberships.getActiveStream(ctx, args.sessionId)
  if (!stream) error('No question request is pending', 409)
  const messageId = stream.state.processingMessageId
  if (!messageId) error('Message not found', 404)
  const row = await getProcessingSegmentRow(ctx, stream)
  if (!row) error('Message not found', 404)

  const part = row.parts.find(
    (candidate) =>
      isPendingAskPart(candidate) && candidate.toolCallId === args.toolCallId,
  )
  if (!part || !isPendingAskPart(part)) {
    error('Question request not found', 409)
  }

  const runningProgram =
    (stream.state.phase === 'streaming' || stream.state.phase === 'pending'
      || stream.state.phase === 'awaiting_approval')
    && (part as { programWaitingForInput?: boolean }).programWaitingForInput
  if (stream.state.phase !== 'awaiting_input' && !runningProgram) {
    error('No question request is pending', 409)
  }

  const agent = await ctx.db.get(stream.agentId)
  const names = agent
    ? await sessionToolNames(ctx, stream.sessionId, agent, stream.invokedBy)
    : []
  const completed = names.includes(ToolNames.ASK_TOOL_NAME)
    ? {
      ...part,
      state: 'output-available',
      output: buildAskToolOutput(
        part.input,
        args.answers,
        toDisplayName(
          (await getSettingsByOwnerId(ctx, ctx.userId))?.displayName,
        ),
      ),
    }
    : {
      ...part,
      state: 'output-error',
      errorText: 'Ask questions is no longer enabled.',
    }
  const parts = row.parts.map((candidate) =>
    candidate === part ? completed : candidate
  )

  await patchSegmentParts(ctx, messageId, row, parts)
  if (stream.programInputPending && !parts.some(isPendingProgramQuestion)) {
    await ctx.db.patch(stream._id, { programInputPending: undefined })
  }
  await settleRequest(ctx, {
    streamId: stream._id,
    messageId,
    contentId: row._id,
    toolCallId: args.toolCallId,
  })
  if (!runningProgram || stream.state.phase === 'awaiting_approval') {
    await resumeIfSettled(ctx, stream, parts)
  }
}

/** Validates untrusted stored tool input and derives the model-facing result. */
export function buildAskToolOutput(
  input: AskToolInput,
  drafts: UserAnswerDraft[],
  answeredBy: string,
): AskToolOutput {
  validateQuestions(input?.questions)
  if (drafts.length !== input.questions.length) {
    error('Every question must be answered')
  }

  const byQuestion = new Map<number, UserAnswerDraft>()
  for (const draft of drafts) {
    if (!Number.isInteger(draft.questionIndex)) {
      error('Question index must be an integer')
    }
    if (byQuestion.has(draft.questionIndex)) {
      error('Each question may only be answered once')
    }
    byQuestion.set(draft.questionIndex, draft)
  }

  input.questions.forEach((question, questionIndex) => {
    const draft = byQuestion.get(questionIndex)
    if (!draft) error('Every question must be answered')
    validateAnswer(question, draft)
  })

  return deriveAskToolOutput(input, drafts, answeredBy)
}

function validateQuestions(questions: AgentQuestion[] | undefined) {
  if (!Array.isArray(questions)) {
    error(`A request must contain 1-${MAX_ASK_QUESTIONS} questions`)
  }
  const invalidCount = questions.length < 1
    || questions.length > MAX_ASK_QUESTIONS
  if (invalidCount) {
    error(`A request must contain 1-${MAX_ASK_QUESTIONS} questions`)
  }
  for (const question of questions) validateQuestion(question)
}

function validateQuestion(question: AgentQuestion) {
  if (!question || typeof question !== 'object') {
    error('Each question must be an object')
  }
  assertBoundedText(question.question, MAX_ASK_QUESTION_CHARS, 'Question')
  validateOptions(question.options)

  const invalidMultiple = question.multiple !== undefined
    && typeof question.multiple !== 'boolean'
  if (invalidMultiple) error('Multiple must be a boolean')
}

function validateOptions(options: AgentQuestion['options']) {
  const invalidCount = !Array.isArray(options)
    || options.length < 2
    || options.length > MAX_ASK_OPTIONS
  if (invalidCount) {
    error(`Each question must contain 2-${MAX_ASK_OPTIONS} options`)
  }

  const labels = new Set<string>()
  let recommended = 0
  for (const option of options) {
    validateOption(option, labels)
    if (option.recommended) recommended++
  }
  if (recommended > 1) error('At most one option may be recommended')
}

function validateOption(
  option: AgentQuestion['options'][number],
  labels: Set<string>,
) {
  if (!option || typeof option !== 'object') {
    error('Each option must be an object')
  }
  assertBoundedText(option.label, MAX_ASK_OPTION_LABEL_CHARS, 'Option label')
  const label = option.label.trim().toLowerCase()
  if (labels.has(label)) error('Option labels must be unique')
  labels.add(label)

  if (option.description !== undefined) {
    assertBoundedText(
      option.description,
      MAX_ASK_OPTION_DESCRIPTION_CHARS,
      'Option description',
    )
  }
  const invalidRecommended = option.recommended !== undefined
    && typeof option.recommended !== 'boolean'
  if (invalidRecommended) error('Recommended must be a boolean')
}

/** Validates one response against its trusted question definition. */
function validateAnswer(question: AgentQuestion, draft: UserAnswerDraft): void {
  const customAnswer = draft.customAnswer?.trim() ?? ''
  const note = draft.note?.trim() ?? ''
  const selected = draft.selectedOptionIndices ?? []
  const hasSelection = selected.length > 0
  const skipped = draft.skipped === true

  validateAnswerFields(draft)
  const answerCount = Number(hasSelection) + Number(Boolean(customAnswer))
    + Number(skipped)
  if (answerCount !== 1) {
    error('Choose options, provide a custom answer, or skip the question')
  }
  if (!hasSelection && note) {
    error('Notes require a selected option')
  }
  validateSelections(question, selected)
}

function validateAnswerFields(draft: UserAnswerDraft) {
  const customAnswerTooLong = draft.customAnswer
    && draft.customAnswer.length > MAX_ASK_RESPONSE_CHARS
  if (customAnswerTooLong) {
    error('Custom answer is too long')
  }
  if (draft.note && draft.note.length > MAX_ASK_RESPONSE_CHARS) {
    error('Answer note is too long')
  }
  if (draft.skipped !== undefined && typeof draft.skipped !== 'boolean') {
    error('Skipped must be a boolean')
  }
  const invalidSelectionType = draft.selectedOptionIndices !== undefined
    && !Array.isArray(draft.selectedOptionIndices)
  if (invalidSelectionType) {
    error('Selected option indices must be an array')
  }
}

function validateSelections(question: AgentQuestion, selected: number[]) {
  if (!question.multiple && selected.length > 1) {
    error('This question only allows one selected option')
  }

  const duplicateSelections = new Set(selected).size !== selected.length
  if (duplicateSelections) error('Selected option is invalid')
  const unsupportedSelection = selected.some(
    (index) => !Number.isInteger(index) || !question.options[index],
  )
  if (unsupportedSelection) error('Selected option is invalid')
}

/** Enforces nonblank, bounded text after crossing a trust boundary. */
function assertBoundedText(value: unknown, max: number, label: string) {
  const invalidText = typeof value !== 'string' || !value.trim()
    || value.length > max
  if (invalidText) {
    error(`${label} must be between 1 and ${max} characters`)
  }
}
