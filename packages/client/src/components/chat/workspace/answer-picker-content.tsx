import { RippleButton, Textarea } from '@/components/ui'
import { ChevronLeftIcon, ChevronRightIcon, XIcon } from '@/components/ui/icons'
import type { AnswerDraft } from '@/lib/chat/question-draft-store'
import { cn } from '@/lib/utils'
import { MAX_ASK_RESPONSE_CHARS } from '@cv/core/limits'
import type { AgentQuestion } from '@cv/core/types'
import type { KeyboardEvent, RefObject } from 'react'

type PickerHeaderProps = {
  questionIndex: number
  questionCount: number
  onNavigate: (index: number) => void
  onAbort: () => void
  onHide: () => void
}

/** Fixed navigation and visibility controls for the question batch. */
export function AnswerPickerHeader({
  questionIndex,
  questionCount,
  onNavigate,
  onAbort,
  onHide,
}: PickerHeaderProps) {
  return (
    <header
      data-slot='answer-picker-header'
      className='flex min-h-11 shrink-0 items-center justify-between gap-2 px-1.5'
    >
      <div className='text-muted-foreground flex items-center text-sm tabular-nums'>
        <RippleButton
          tabIndex={-1}
          variant='stealth'
          size='icon-sm'
          aria-label='Previous question'
          disabled={questionIndex === 0}
          onClick={() => onNavigate(questionIndex - 1)}
        >
          <ChevronLeftIcon />
        </RippleButton>
        <span className='min-w-14 text-center'>
          {questionIndex + 1} of {questionCount}
        </span>
        <RippleButton
          tabIndex={-1}
          variant='stealth'
          size='icon-sm'
          aria-label='Next question'
          disabled={questionIndex === questionCount - 1}
          onClick={() => onNavigate(questionIndex + 1)}
        >
          <ChevronRightIcon />
        </RippleButton>
      </div>
      <div className='flex items-center gap-1 pr-1.5'>
        <RippleButton
          tabIndex={-1}
          variant='stealth'
          size='sm'
          onClick={onHide}
        >
          Hide
        </RippleButton>
        <RippleButton
          tabIndex={-1}
          variant='stealth'
          size='icon-sm'
          aria-label='Abort agent turn'
          title='Stop turn'
          onClick={onAbort}
        >
          <XIcon />
        </RippleButton>
      </div>
    </header>
  )
}

type QuestionBodyProps = {
  question: AgentQuestion
  optionOrder: number[]
  answer: AnswerDraft
  choicesRef: RefObject<HTMLDivElement | null>
  textRef: RefObject<HTMLTextAreaElement | null>
  onSelectOption: (optionIndex: number) => void
  onTextChange: (text: string) => void
}

/** Scrollable question, choices, and the single adaptive text field. */
export function AnswerPickerBody({
  question,
  optionOrder,
  answer,
  choicesRef,
  textRef,
  onSelectOption,
  onTextChange,
}: QuestionBodyProps) {
  const selected = answer.skipped
    ? new Set<number>()
    : new Set(answer.selectedOptionIndices)
  const selectionMode = answer.selectedOptionIndices.length > 0

  return (
    <div
      data-slot='answer-picker-body'
      className='min-h-0 flex-1 space-y-1.5 overflow-y-auto px-3 pt-0.5'
    >
      <div>
        <h2
          data-slot='answer-picker-question'
          className='text-foreground text-sm font-medium whitespace-pre-wrap'
        >
          {question.question}
        </h2>
        {question.multiple && (
          <div className='text-muted-foreground mt-1 text-xs'>
            Select one or more
          </div>
        )}
      </div>
      <div
        ref={choicesRef}
        tabIndex={-1}
        data-slot='answer-picker-options'
        className='space-y-1.5 outline-none'
        role={question.multiple ? 'group' : 'radiogroup'}
        aria-label={question.question}
        onKeyDown={moveOptionFocus}
      >
        {optionOrder.map((optionIndex, position) => (
          <OptionCard
            key={optionIndex}
            option={question.options[optionIndex]!}
            shortcut={position + 1}
            multiple={question.multiple === true}
            selected={selected.has(optionIndex)}
            onSelect={() => onSelectOption(optionIndex)}
          />
        ))}
      </div>

      <Textarea
        ref={textRef}
        tabIndex={-1}
        data-slot='answer-picker-input'
        rows={1}
        maxLength={MAX_ASK_RESPONSE_CHARS}
        disabled={answer.skipped}
        value={answer.skipped
          ? ''
          : selectionMode
          ? answer.note
          : answer.customAnswer}
        onChange={(event) => onTextChange(event.target.value)}
        placeholder={answer.skipped
          ? 'Question skipped'
          : selectionMode
          ? 'Add context (optional)…'
          : 'Say something else…'}
        aria-label={selectionMode ? 'Additional context' : 'Custom answer'}
        // dprint-ignore
        className="bg-background/60 border-border max-h-20 min-h-8! rounded-lg px-3 text-sm shadow-none focus-visible:border-ring"
      />
    </div>
  )
}

const optionSelector = '[data-slot="answer-picker-option"]'

/** Focuses the first displayed choice when entering a question's options. */
export function focusFirstAnswerOption(group: HTMLDivElement | null) {
  const first = group?.querySelector<HTMLButtonElement>(optionSelector)
  if (first) first.focus()
  else group?.focus({ preventScroll: true })
}

/** Moves focus through the choices in display order. */
function moveOptionFocus(event: KeyboardEvent<HTMLDivElement>) {
  if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return

  const choices = Array.from(
    event.currentTarget.querySelectorAll<HTMLButtonElement>(optionSelector),
  )
  if (choices.length === 0) return

  const current = choices.findIndex((choice) => choice === event.target)
  const direction = event.key === 'ArrowDown' ? 1 : -1
  const next = current < 0
    ? (direction === 1 ? 0 : choices.length - 1)
    : (current + direction + choices.length) % choices.length

  event.preventDefault()
  event.stopPropagation()
  choices[next]?.focus()
}

type OptionCardProps = {
  option: AgentQuestion['options'][number]
  shortcut: number
  multiple: boolean
  selected: boolean
  onSelect: () => void
}

/** Numbered choice card with optional recommendation metadata. */
function OptionCard({
  option,
  shortcut,
  multiple,
  selected,
  onSelect,
}: OptionCardProps) {
  return (
    <RippleButton
      tabIndex={-1}
      data-slot='answer-picker-option'
      variant='plain'
      role={multiple ? 'checkbox' : 'radio'}
      aria-checked={selected}
      onClick={onSelect}
      className={cn(
        'h-auto min-h-11 w-full justify-start rounded-lg border px-3 py-1.5 text-left whitespace-normal',
        'focus:border-primary focus-ring-none',
        selected
          ? 'border-primary bg-primary/10'
          : 'hover:bg-m3-surface-container border-transparent',
      )}
    >
      <kbd className='bg-muted text-muted-foreground rounded shrink-0 px-1.5 py-0.5 font-mono text-[11px]'>
        {shortcut}
      </kbd>
      <span className='min-w-0 flex-1'>
        <span className='flex flex-wrap items-center gap-1.5'>
          <span>{option.label}</span>
          {option.recommended && (
            <span className='bg-primary/15 text-primary rounded-full px-2 py-0.5 text-[10px] font-semibold uppercase'>
              Recommended
            </span>
          )}
        </span>
        {option.description && (
          <span className='text-muted-foreground mt-0.5 block text-xs font-normal'>
            {option.description}
          </span>
        )}
      </span>
    </RippleButton>
  )
}

type PickerFooterProps = {
  completeCount: number
  questionCount: number
  currentComplete: boolean
  skipped: boolean
  lastQuestion: boolean
  allComplete: boolean
  submitting: boolean
  skipRef: RefObject<HTMLButtonElement | null>
  advanceRef: RefObject<HTMLButtonElement | null>
  onToggleSkip: () => void
  onAdvance: () => void
}

/** Fixed completion controls, including an explicit reversible skip. */
export function AnswerPickerFooter({
  completeCount,
  questionCount,
  currentComplete,
  skipped,
  lastQuestion,
  allComplete,
  submitting,
  skipRef,
  advanceRef,
  onToggleSkip,
  onAdvance,
}: PickerFooterProps) {
  return (
    <footer
      data-slot='answer-picker-footer'
      className='flex shrink-0 items-center justify-between gap-3 px-5 py-3'
    >
      <span className='text-muted-foreground text-xs tabular-nums'>
        {completeCount}/{questionCount} complete
      </span>
      <div className='flex items-center gap-2'>
        <RippleButton
          ref={skipRef}
          size='sm'
          tabIndex={-1}
          variant='stealth'
          aria-pressed={skipped}
          disabled={submitting}
          onClick={onToggleSkip}
          className={cn('h-9 px-3.5', skipped && 'bg-muted')}
        >
          {skipped ? 'Skipped' : 'Skip'}
        </RippleButton>
        <RippleButton
          ref={advanceRef}
          size='sm'
          tabIndex={-1}
          className='h-9 px-3.5'
          disabled={!currentComplete || (lastQuestion && !allComplete) || submitting}
          onClick={onAdvance}
        >
          {lastQuestion ? 'Submit' : 'Next'}
        </RippleButton>
      </div>
    </footer>
  )
}
