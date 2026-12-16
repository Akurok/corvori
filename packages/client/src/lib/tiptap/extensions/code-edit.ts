import {
  type CodeGate,
  INDENT_UNIT,
  autoClosePairs,
  backspaceIndent,
  deletePair,
} from '@/lib/tiptap/code-pairs'
import { Extension } from '@tiptap/core'
import { closeHistory } from '@tiptap/pm/history'
import { Plugin, PluginKey, TextSelection } from '@tiptap/pm/state'
import type { EditorView } from '@tiptap/pm/view'
import type { Editor } from '@tiptap/react'

/** Caret is inside a real code block (this extension's editable region). */
const inCodeBlock: CodeGate = (state, pos) =>
  state.doc.resolve(pos).parent.type.name === 'codeBlock'

/** Basic code editing functionality with indent support and common shortcuts. */
export const CodeEdit = Extension.create({
  name: 'codeEdit',
  // Let Ctrl/Cmd-Enter win over codeBlock's exitCode binding
  priority: 200,
  addKeyboardShortcuts() {
    return {
      Tab: () => adjustIndent(this.editor, false),
      'Shift-Tab': () => adjustIndent(this.editor, true),
      Enter: () => newlineKeepIndent(this.editor),
      'Shift-Enter': () => newlineKeepIndent(this.editor),
      Home: () => moveToLineEdge(this.editor, 'start'),
      End: () => moveToLineEdge(this.editor, 'end'),
      'Shift-Home': () => moveToLineEdge(this.editor, 'start', true),
      'Shift-End': () => moveToLineEdge(this.editor, 'end', true),
    }
  },
  addProseMirrorPlugins() {
    return [
      new Plugin({
        key: new PluginKey('codeEdit'),
        props: {
          handleKeyDown: (view, event) =>
            insertLineBelow(view, event) ||
            deletePair(view, event, inCodeBlock) ||
            backspaceIndent(view, event, inCodeBlock),
          handleTextInput: (view, from, to, text) => {
            if (shouldBreakHistory(view, from, text))
              view.dispatch(closeHistory(view.state.tr))
            return autoClosePairs(view, from, to, text, inCodeBlock)
          },
        },
      }),
    ]
  },
})

const WORD = /[\w$]/

function codeLineBounds(text: string, offset: number) {
  const start = offset === 0 ? 0 : text.lastIndexOf('\n', offset - 1) + 1
  const nextBreak = text.indexOf('\n', offset)
  return { start, end: nextBreak === -1 ? text.length : nextBreak }
}

/** Use code offsets since the browser can land before the preceding newline. */
function moveToLineEdge(
  editor: Editor,
  edge: 'start' | 'end',
  extend = false,
): boolean {
  const { doc, selection, tr } = editor.state
  if (!(selection instanceof TextSelection)) return false

  const { $head } = selection
  if ($head.parent.type.name !== 'codeBlock') return false

  const line = codeLineBounds($head.parent.textContent, $head.parentOffset)
  const head = $head.start() + line[edge]
  const anchor = extend ? selection.anchor : head
  tr.setSelection(TextSelection.create(doc, anchor, head))
  editor.view.dispatch(tr.scrollIntoView())
  return true
}

/** Undo condition with word/token boundary awareness. */
function shouldBreakHistory(
  view: EditorView,
  from: number,
  text: string,
): boolean {
  if (text.length !== 1) return false

  const $from = view.state.doc.resolve(from)
  if ($from.parent.type.name !== 'codeBlock' || $from.parentOffset === 0) {
    return false
  }

  const prev = $from.parent.textBetween(
    $from.parentOffset - 1,
    $from.parentOffset,
  )

  return WORD.test(prev) && !WORD.test(text)
}

/** Ctrl/Cmd-Enter inserts a line below without splitting the current line. */
function insertLineBelow(view: EditorView, event: KeyboardEvent): boolean {
  if (event.key !== 'Enter') return false
  if ((!event.ctrlKey && !event.metaKey) || event.shiftKey || event.altKey)
    return false

  const { state } = view
  const { to } = state.selection
  const $to = state.doc.resolve(to)
  if ($to.parent.type.name !== 'codeBlock') return false

  event.preventDefault()
  event.stopPropagation()

  const text = $to.parent.textContent
  const { start, end } = codeLineBounds(text, $to.parentOffset)
  const line = text.slice(start, end)
  const indent = line.match(/^[ \t]*/)![0]

  const { indent: nextIndent } = applyIndentRules({
    before: line,
    after: '',
    indent,
  })

  const insertAt = $to.start() + end
  const insert = '\n' + nextIndent
  const tr = closeHistory(state.tr.insertText(insert, insertAt))

  tr.setSelection(TextSelection.create(tr.doc, insertAt + insert.length))
  view.dispatch(tr.scrollIntoView())
  return true
}

/** What an indent rule sees about the line the caret sits on. */
export type IndentContext = {
  /** The current line, up to the caret. */
  before: string
  /** The current line, from the caret onwards. */
  after: string
  /** Leading whitespace of the current line. */
  indent: string
}

/** How a newline should be indented. */
export type IndentResult = {
  /** Indentation for the line the caret lands on. */
  indent: string
  /** If set, the text after the caret moves to its own line at this indent. */
  closeIndent?: string
}

type IndentRule = (ctx: IndentContext) => IndentResult | null

const CLOSING: Record<string, string> = { '{': '}', '(': ')', '[': ']' }

/** Adds a level of indent after an opening bracket. */
const bracketRule: IndentRule = ({ before, after, indent }) => {
  const close = CLOSING[before.trimEnd().slice(-1)]
  if (!close) return null
  const inner = indent + INDENT_UNIT
  if (after.trimStart().startsWith(close))
    return { indent: inner, closeIndent: indent }
  return { indent: inner }
}

/** Ordered indent rules. */
const INDENT_RULES: IndentRule[] = [bracketRule]

/** Runs the indent rules in order. First match wins. */
export function applyIndentRules(ctx: IndentContext): IndentResult {
  for (const rule of INDENT_RULES) {
    const applied = rule(ctx)
    if (applied) return applied
  }
  return { indent: ctx.indent }
}

/** Inserts a newline, preserving indentation and applying any indent rules. */
export function newlineKeepIndent(editor: Editor): boolean {
  const { state } = editor
  const { from, empty } = state.selection
  const $from = state.doc.resolve(from)
  if (!empty || $from.parent.type.name !== 'codeBlock') return false

  const textBefore = $from.parent.textBetween(0, $from.parentOffset, '\n')
  const before = textBefore.slice(textBefore.lastIndexOf('\n') + 1)
  const indent = before.match(/^[ \t]*/)![0]
  const rest = $from.parent.textBetween(
    $from.parentOffset,
    $from.parent.content.size,
    '\n',
  )
  const nl = rest.indexOf('\n')
  const after = nl === -1 ? rest : rest.slice(0, nl)

  const result = applyIndentRules({ before, after, indent })

  const tr = closeHistory(state.tr)
  if (result.closeIndent === undefined) {
    tr.insertText('\n' + result.indent)
  } else {
    tr.insertText('\n' + result.indent + '\n' + result.closeIndent)
    tr.setSelection(
      TextSelection.create(tr.doc, from + 1 + result.indent.length),
    )
  }
  editor.view.dispatch(tr.scrollIntoView())
  return true
}

function adjustIndent(editor: Editor, outdent: boolean): boolean {
  const { state } = editor
  const { doc, selection } = state
  const { from, to, empty } = selection
  const $from = doc.resolve(from)
  if ($from.parent.type.name !== 'codeBlock') return false
  // Let the fallback handle selections spanning multiple text blocks
  if (!empty && !$from.sameParent(doc.resolve(to))) return false

  // A caret indent simply inserts the indent unit at the cursor
  if (empty && !outdent) {
    editor.view.dispatch(state.tr.insertText(INDENT_UNIT, from))
    return true
  }

  const blockStart = $from.start()
  const tr = state.tr
  let shift = 0

  for (const line of lineRanges($from.parent.textContent)) {
    const lineFrom = blockStart + line.start
    if (lineFrom > to || blockStart + line.end < from) continue
    if (outdent) {
      const count = leadingSpaces(line.text, INDENT_UNIT.length)
      if (count > 0) {
        tr.delete(lineFrom + shift, lineFrom + shift + count)
        shift -= count
      }
    } else {
      tr.insertText(INDENT_UNIT, lineFrom + shift)
      shift += INDENT_UNIT.length
    }
  }

  if (tr.docChanged) editor.view.dispatch(tr)
  return true
}

type LineRange = { start: number; end: number; text: string }

function lineRanges(text: string): LineRange[] {
  const ranges: LineRange[] = []
  let start = 0
  for (let i = 0; i <= text.length; i++) {
    if (i === text.length || text[i] === '\n') {
      ranges.push({ start, end: i, text: text.slice(start, i) })
      start = i + 1
    }
  }
  return ranges
}

function leadingSpaces(text: string, max: number): number {
  let n = 0
  while (n < max && text[n] === ' ') n++
  return n
}
