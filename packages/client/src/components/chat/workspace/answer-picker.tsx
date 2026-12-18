import { useAccountId } from '@/hooks/account-scope'
import { useSettings } from '@/hooks/chat'
import type { PendingAnswer } from '@/hooks/chat/answer-review'
import {
  type AskPart,
  clampQuestionIndex,
  initialAnswers,
  isAnswerComplete,
  optimisticallyAnswer,
  toAnswerDrafts,
  toggleAnswerOption,
  updateAnswer,
} from '@/lib/chat/ask-tool'
import {
  type AnswerDraft,
  clearQuestionDraft,
  getQuestionDraft,
  type QuestionDraft,
  setQuestionDraft,
} from '@/lib/chat/question-draft-store'
import { toastError } from '@/lib/notifications'
import { cn } from '@/lib/utils'
import { api } from '@cv/convex/_generated/api'
import type { Id } from '@cv/convex/_generated/dataModel'
import type { AgentQuestion } from '@cv/core/types'
import { toDisplayName } from '@cv/core/utils/names'
import { useMutation } from 'convex/react'
import {
  type RefObject,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react'

import {
  AnswerPickerBody,
  AnswerPickerFooter,
  AnswerPickerHeader,
  focusFirstAnswerOption,
} from './answer-picker-content'

export type AnswerPickerProps = {
  request: PendingAnswer
  className?: string
  /** Current visual viewport height, used to stay above mobile keyboards. */
  viewportHeight?: number
  restoreFocusRef?: RefObject<{ focus(options?: FocusOptions): void } | null>
  onAbort?: () => void
  onHide: () => void
}

/** Composes picker state, submission, keybinds, and the three UI regions. */
export function AnswerPicker({
  request: { sessionId, part, draftKey },
  className,
  viewportHeight,
  restoreFocusRef,
  onAbort,
  onHide,
}: AnswerPickerProps) {
  const userId = useAccountId()
  const rootRef = useRef<HTMLDivElement>(null)
  const choicesRef = useRef<HTMLDivElement>(null)
  const textRef = useRef<HTMLTextAreaElement>(null)
  const skipRef = useRef<HTMLButtonElement>(null)
  const advanceRef = useRef<HTMLButtonElement>(null)
  const picker = usePickerState(part.input.questions, draftKey)

  const submission = useAnswerSubmission({
    sessionId,
    part,
    draftKey,
  })

  const question = part.input.questions[picker.questionIndex]!
  const optionOrder = useMemo(
    () => getOptionOrder(question.options),
    [question.options],
  )
  const answer = picker.answers[picker.questionIndex]!
  const completeCount = picker.answers.filter(isAnswerComplete).length
  const lastQuestion = picker.questionIndex === part.input.questions.length - 1

  function advance(answers: AnswerDraft[]) {
    const { questionIndex, goTo } = picker
    if (!isAnswerComplete(answers[questionIndex]!)) return

    const next = lastQuestion
      ? answers.findIndex((draft) => !isAnswerComplete(draft))
      : questionIndex + 1
    if (next === -1) void submission.submit({ questionIndex, answers })
    else goTo(next)
  }

  const advanceCurrent = () => advance(picker.answers)
  const toggleSkip = () => {
    const answers = picker.toggleSkip()
    if (!answer.skipped) advance(answers)
  }

  usePickerFocus(choicesRef, picker.questionIndex, restoreFocusRef)

  useAnswerPickerKeybinds({
    rootRef,
    choicesRef,
    textRef,
    skipRef,
    advanceRef,
    optionOrder,
    questionIndex: picker.questionIndex,
    questionCount: part.input.questions.length,
    onNavigate: picker.goTo,
    onSelectOption: picker.selectOption,
    onAdvance: advanceCurrent,
  })

  const abort = () => {
    clearQuestionDraft(userId, draftKey)
    onAbort?.()
  }

  return (
    <div
      ref={rootRef}
      tabIndex={-1}
      data-slot="answer-picker"
      className={cn(
        'bg-m3-surface-container-low flex max-h-[min(70dvh,36rem)] w-full flex-col overflow-hidden rounded-xl border shadow-lg outline-none',
        className,
      )}
      style={
        viewportHeight === undefined
          ? undefined
          : {
              maxHeight: `min(70dvh, 36rem, ${Math.max(0, viewportHeight - 32)}px)`,
            }
      }
    >
      <AnswerPickerHeader
        questionIndex={picker.questionIndex}
        questionCount={part.input.questions.length}
        onNavigate={picker.goTo}
        onAbort={abort}
        onHide={onHide}
      />
      <AnswerPickerBody
        question={question}
        optionOrder={optionOrder}
        answer={answer}
        choicesRef={choicesRef}
        textRef={textRef}
        onSelectOption={picker.selectOption}
        onTextChange={picker.updateText}
      />
      <AnswerPickerFooter
        completeCount={completeCount}
        questionCount={part.input.questions.length}
        currentComplete={isAnswerComplete(answer)}
        skipped={answer.skipped}
        lastQuestion={lastQuestion}
        allComplete={completeCount === part.input.questions.length}
        submitting={submission.submitting}
        skipRef={skipRef}
        advanceRef={advanceRef}
        onToggleSkip={toggleSkip}
        onAdvance={advanceCurrent}
      />
    </div>
  )
}

/** Puts recommended choices first while keeping the original answer indices. */
function getOptionOrder(options: AgentQuestion['options']) {
  const recommended: number[] = []
  const other: number[] = []
  options.forEach((option, index) => {
    const group = option.recommended ? recommended : other
    group.push(index)
  })
  return [...recommended, ...other]
}

/** Owns draft hydration, persistence, and edits for the current question. */
function usePickerState(
  questions: AgentQuestion[],
  draftKey: string,
) {
  const userId = useAccountId()
  const saved = useMemo(
    () => getQuestionDraft(userId, draftKey),
    [draftKey, userId],
  )
  const [questionIndex, setQuestionIndex] = useState(() =>
    clampQuestionIndex(saved?.questionIndex ?? 0, questions.length),
  )
  const [answers, setAnswers] = useState<AnswerDraft[]>(() =>
    initialAnswers(questions, saved?.answers),
  )

  useEffect(() => {
    setQuestionDraft(userId, draftKey, { questionIndex, answers })
  }, [answers, draftKey, questionIndex, userId])

  const goTo = useCallback(
    (index: number) => {
      setQuestionIndex(clampQuestionIndex(index, questions.length))
    },
    [questions.length],
  )

  const updateCurrent = useCallback(
    (update: (answer: AnswerDraft) => AnswerDraft) => {
      setAnswers((current) => updateAnswer(current, questionIndex, update))
    },
    [questionIndex],
  )

  const selectOption = useCallback(
    (optionIndex: number) => {
      const multiple = questions[questionIndex]?.multiple === true
      updateCurrent((value) => toggleAnswerOption(value, optionIndex, multiple))
    },
    [questionIndex, questions, updateCurrent],
  )

  const updateText = useCallback(
    (text: string) => {
      updateCurrent((value) =>
        value.selectedOptionIndices.length === 0
          ? { ...value, skipped: false, customAnswer: text }
          : { ...value, skipped: false, note: text },
      )
    },
    [updateCurrent],
  )

  function toggleSkip() {
    const updated = updateAnswer(answers, questionIndex, (value) => ({
      ...value,
      skipped: !value.skipped,
    }))
    setAnswers(updated)
    return updated
  }

  return {
    questionIndex,
    answers,
    goTo,
    selectOption,
    updateText,
    toggleSkip,
  }
}

type SubmissionArgs = {
  sessionId: Id<'sessions'>
  part: AskPart
  draftKey: string
}

/** Submits one complete batch and clears only the accepted local draft. */
function useAnswerSubmission({
  sessionId,
  part,
  draftKey,
}: SubmissionArgs) {
  const userId = useAccountId()
  const [submitting, setSubmitting] = useState(false)
  const settings = useSettings()
  const answeredBy = toDisplayName(settings?.displayName)

  const answerQuestions = useMutation(
    api.chat.answerQuestions,
  ).withOptimisticUpdate((store, args) =>
    optimisticallyAnswer(store, args, answeredBy),
  )

  async function submit(draft: QuestionDraft) {
    if (!draft.answers.every(isAnswerComplete) || submitting) return
    setSubmitting(true)
    // Keep the latest skip if the optimistic update unmounts the picker.
    setQuestionDraft(userId, draftKey, draft)
    try {
      await answerQuestions({
        sessionId,
        toolCallId: part.toolCallId,
        answers: toAnswerDrafts(draft.answers),
      })
      clearQuestionDraft(userId, draftKey)
    } catch (err) {
      // Convex rolls the optimistic part back to the accepted responder's data
      toastError(err)
      setSubmitting(false)
    }
  }

  return { submit, submitting }
}

/** Focuses the current question and hands focus back to the composer on close. */
function usePickerFocus(
  choicesRef: RefObject<HTMLDivElement | null>,
  questionIndex: number,
  restoreFocusRef?: RefObject<{ focus(options?: FocusOptions): void } | null>,
) {
  useEffect(() => {
    focusFirstAnswerOption(choicesRef.current)
  }, [choicesRef, questionIndex])

  useEffect(() => {
    const restoreFocusTarget = restoreFocusRef?.current
    return () => restoreFocusTarget?.focus({ preventScroll: true })
  }, [restoreFocusRef])
}

type KeybindArgs = {
  rootRef: RefObject<HTMLDivElement | null>
  choicesRef: RefObject<HTMLDivElement | null>
  textRef: RefObject<HTMLTextAreaElement | null>
  skipRef: RefObject<HTMLButtonElement | null>
  advanceRef: RefObject<HTMLButtonElement | null>
  optionOrder: number[]
  questionIndex: number
  questionCount: number
  onNavigate: (index: number) => void
  onSelectOption: (index: number) => void
  onAdvance: () => void
}

/** Keeps picker shortcuts out of the adaptive text field. */
function useAnswerPickerKeybinds({
  rootRef,
  choicesRef,
  textRef,
  skipRef,
  advanceRef,
  optionOrder,
  questionIndex,
  questionCount,
  onNavigate,
  onSelectOption,
  onAdvance,
}: KeybindArgs) {
  useEffect(() => {
    function handleKeyDown(event: KeyboardEvent) {
      const root = rootRef.current
      if (!root || !root.contains(document.activeElement)) return

      const active = document.activeElement as HTMLElement | null
      const typing =
        active instanceof HTMLTextAreaElement ||
        active instanceof HTMLInputElement ||
        active?.isContentEditable

      if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
        event.preventDefault()
        onAdvance()
        return
      }
      if (event.key === 'Tab') {
        movePickerFocus(event, active, choicesRef.current, [
          textRef.current,
          advanceRef.current,
          skipRef.current,
        ])
        return
      }
      if (typing) return

      const position = Number(event.key) - 1
      if (isOptionShortcut(event, position, optionOrder.length)) {
        event.preventDefault()
        onSelectOption(optionOrder[position]!)
      } else if (event.key === 'ArrowLeft' && questionIndex > 0) {
        event.preventDefault()
        onNavigate(questionIndex - 1)
      } else if (
        event.key === 'ArrowRight' &&
        questionIndex < questionCount - 1
      ) {
        event.preventDefault()
        onNavigate(questionIndex + 1)
      }
    }

    window.addEventListener('keydown', handleKeyDown, { capture: true })

    return () => {
      window.removeEventListener('keydown', handleKeyDown, { capture: true })
    }
  }, [
    onAdvance,
    onNavigate,
    onSelectOption,
    optionOrder,
    questionCount,
    questionIndex,
    choicesRef,
    rootRef,
    textRef,
    skipRef,
    advanceRef,
  ])
}

/** Cycles keyboard focus through the picker controls. */
function movePickerFocus(
  event: KeyboardEvent,
  active: HTMLElement | null,
  choices: HTMLDivElement | null,
  controls: (HTMLElement | null)[],
) {
  const targets = [choices, ...controls].filter(
    (control): control is HTMLElement => control !== null && !control.matches(':disabled'),
  )
  if (!targets.length) return

  event.preventDefault()
  event.stopPropagation()
  const index = targets.findIndex((target) => target.contains(active))
  const direction = event.shiftKey ? -1 : 1
  const next = index < 0
    ? (event.shiftKey ? targets.length - 1 : 0)
    : (index + direction + targets.length) % targets.length
  const target = targets[next]
  if (target === choices) focusFirstAnswerOption(choices)
  else target?.focus({ preventScroll: true })
}

/** Whether a bare number key maps to an available option. */
function isOptionShortcut(
  event: KeyboardEvent,
  position: number,
  optionCount: number,
) {
  return (
    !event.metaKey &&
    !event.ctrlKey &&
    !event.altKey &&
    Number.isInteger(position) &&
    position >= 0 &&
    position < optionCount
  )
}
