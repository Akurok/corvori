import { inSourceCode } from '@/lib/tiptap/inline-source'
import { inTopLevelParagraph } from '@/lib/tiptap/lines'
import { sourceCodeManager } from '@/lib/tiptap/source-context'
import { Extension } from '@tiptap/core'
import { Plugin, TextSelection, type EditorState } from '@tiptap/pm/state'
import type { EditorView } from '@tiptap/pm/view'
import type { Editor } from '@tiptap/react'

const CODE_FENCE = /^(?:```|~~~)([^\s`~]*)[ \t]*$/

const BLOCK_OPENERS = [
  /^#{1,6}\s$/,
  /^\s*>\s$/,
  /^\s*[-+*]\s$/,
  /^\d+\.\s$/,
  /^(?:---|—-|___\s|\*\*\*\s)$/,
]

/** Opens fenced code as soon as the third backtick is typed. */
export const BlockOpeners = Extension.create({
  name: 'blockOpeners',
  priority: 160,

  addProseMirrorPlugins() {
    return [new Plugin({
      props: {
        handleTextInput: (view, from, to, text) =>
          from === to && text === '`' && openCodeFence(view, text),
      },
    })]
  },
})

/** Opens a fence or offers a completed line opener to native input rules. */
export function openLineBlock(editor: Editor): boolean {
  const { state, view } = editor
  if (!opensBlock(state, '\n')) return false
  if (openCodeFence(view)) return true

  const caret = state.selection.from
  const insert = () => state.tr.insertText(' ', caret)
  return view.someProp('handleTextInput', (handler) =>
    handler(view, caret, caret, ' ', insert),
  ) === true
}

/** Whether typing at this position would complete a Markdown block opener. */
export function opensBlock(state: EditorState, typed: string): boolean {
  const { $from, empty } = state.selection
  if (!empty || !inTopLevelParagraph($from)) return false
  if (inSourceCode($from, sourceCodeManager(state))) return false

  const before = $from.parent.textBetween(0, $from.parentOffset)
  const input = before + typed
  if ($from.parentOffset === $from.parent.content.size) {
    const fence = typed === '\n' ? before : input
    if (CODE_FENCE.test(fence)) return true
  }
  return BLOCK_OPENERS.some((opener) => opener.test(input))
}

function openCodeFence(view: EditorView, typed = ''): boolean {
  const { state } = view
  const { $from, empty } = state.selection
  if (!empty || !inTopLevelParagraph($from) || view.composing) return false
  if ($from.parentOffset !== $from.parent.content.size) return false
  const match = CODE_FENCE.exec($from.parent.textContent + typed)
  const type = state.schema.nodes.codeBlock
  if (!match || !type) return false

  const start = $from.before()
  const tr = state.tr.replaceWith(start, $from.after(), type.create({
    language: match[1] || null,
  }))
  tr.setSelection(TextSelection.create(tr.doc, start + 1))
  view.dispatch(tr.scrollIntoView())
  return true
}
