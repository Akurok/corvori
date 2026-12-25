import { serializeSliceToMarkdown } from '@/lib/tiptap/serialize'
import { writingTarget } from '@/lib/tiptap/writing-target'
import { proseContent } from '@cv/core/documents'
import { MAX_REWORD_SELECTION_CHARS } from '@cv/core/reword'
import type { Editor } from '@tiptap/core'
import { closeHistory } from '@tiptap/pm/history'
import { Fragment, Slice } from '@tiptap/pm/model'
import { type EditorState, TextSelection } from '@tiptap/pm/state'
import { Decoration, DecorationSet } from '@tiptap/pm/view'
import { writingPreview } from './decorations'

export type Request = ReturnType<typeof capture>

function point(editor: Editor, pos: number, end: boolean) {
  const at = editor.state.doc.resolve(pos)
  if (at.depth) return { uid: String(at.node(1).attrs.uid), offset: pos - at.before(1) }
  const adjacent = end ? at.nodeBefore : at.nodeAfter
  if (!adjacent) throw new Error('Choose a text passage')
  return { uid: String(adjacent.attrs.uid), offset: end ? adjacent.nodeSize : 0 }
}

function boundary(editor: Editor, from: number, to: number) {
  const doc = editor.state.doc
  const start = doc.resolve(from)
  const end = doc.resolve(to)
  return {
    before: doc.textBetween(Math.max(start.start(), from - 128), from, '\n', '\n'),
    after: doc.textBetween(to, Math.min(end.end(), to + 8), '\n', '\n'),
  }
}

// Join both ends of a multiline continuation to the surrounding paragraph.
function insertProse(editor: Editor, pos: number, text: string) {
  const { schema, doc, tr } = editor.state
  const at = doc.resolve(pos)
  if (at.parent.type.spec.code) {
    editor.view.dispatch(closeHistory(tr).insertText(text, pos))
    editor.view.dispatch(closeHistory(editor.state.tr))
    editor.commands.focus()
    return
  }
  const marks = at.marks()
  const paragraphs = proseContent(text).map(nodes =>
    schema.nodes.paragraph.create(null,
      nodes.map(node =>
        node.text ? schema.text(node.text, marks) : schema.nodes.hardBreak.create()
      ))
  )
  const slice = new Slice(Fragment.fromArray(paragraphs), 1, 1)
  closeHistory(tr).replaceRange(pos, pos, slice)
  tr.setSelection(TextSelection.near(tr.doc.resolve(tr.mapping.map(pos, 1))))
  editor.view.dispatch(tr)
  editor.view.dispatch(closeHistory(editor.state.tr))
  editor.commands.focus()
}

/** Retain word separators even when Markdown serialization drops trailing spaces. */
function rewriteSpacing(editor: Editor) {
  const { doc, selection } = editor.state
  const { from, to } = selection
  const original = doc.textBetween(from, to, '\n', '\n')
  const left = original.match(/^[\t \u00a0]+/u)?.[0] ?? ''
  const right = original.match(/[\t \u00a0]+$/u)?.[0] ?? ''
  return (value: string) => {
    if (!value || selection.empty) return value
    return left + value.trim() + right
  }
}

export function capture(editor: Editor, continuation = false) {
  const { selection } = editor.state
  if (continuation && !selection.empty) {
    throw new Error('Place the cursor where you want to continue')
  }
  if (!selection.empty) {
    editor.state.doc.nodesBetween(selection.from, selection.to, node => {
      if (node.type.name === 'documentEmbed') {
        throw new Error('Select text without embedded media or widgets.')
      }
    })
  }
  const text = selection.empty
    ? ''
    : serializeSliceToMarkdown(editor, selection.content())
  if (!selection.empty && !text.trim()) throw new Error('Select text to rewrite')
  if (text.length > MAX_REWORD_SELECTION_CHARS) {
    throw new Error('Select a shorter passage')
  }
  const target = writingTarget(editor)
  const edges = boundary(editor, selection.from, selection.to)
  function range() {
    const current = target.range()
    if (!selection.empty) return current
    const next = boundary(editor, current.from, current.to)
    if (edges.before !== next.before || edges.after !== next.after) {
      throw new Error('The text at the cursor changed. Try again.')
    }
    return current
  }
  return {
    target: {
      ...target,
      range,
      replace(value: string) {
        const { from } = range()
        if (continuation && value.includes('\n')) {
          insertProse(editor, from, value)
        } else target.replace(value)
      },
    },
    selection: text,
    format: rewriteSpacing(editor),
    continuation,
    followsWord: continuation && /[\p{L}\p{M}\p{N}]$/u.test(edges.before),
    positions() {
      const { from, to } = range()
      return { from: point(editor, from, false), to: point(editor, to, true) }
    },
  }
}

/** The toolbar follows the final source block, even before text starts arriving. */
export function writingBlocks(state: EditorState) {
  const items = writingPreview.getState(state)?.find()
  if (!items?.length) return
  let first = items[0].from
  let to = items[0].to
  for (const item of items) {
    first = Math.min(first, item.from)
    to = Math.max(to, item.to)
  }
  const start = state.doc.resolve(first)
  if (start.depth) return { from: start.before(1), to }
  if (first < to) return { from: first, to }
  if (start.nodeBefore) return { from: first - start.nodeBefore.nodeSize, to }
}

export function previewElements() {
  const toolbar = document.createElement('div')
  toolbar.className = 'document-writing-bar'
  const output = document.createElement('span')
  output.className = 'document-writing-preview'
  return { toolbar, output }
}

type Elements = ReturnType<typeof previewElements>

/** Present a private replacement without writing partial text into shared content. */
export function showPreview(
  editor: Editor,
  { from, to }: { from: number; to: number },
  { toolbar, output }: Elements,
  replace: boolean,
) {
  const { doc, tr } = editor.state
  const end = doc.resolve(to)
  const anchor = end.depth ? end.after(1) : to
  const items = [Decoration.widget(anchor, toolbar, {
    side: -1,
    stopEvent: () => true,
    ignoreSelection: true,
  })]
  if (from < to) {
    const name = replace ? 'document-writing-hidden' : 'document-writing-source'
    items.push(Decoration.inline(from, to, { class: name }))
    if (replace) {
      // Collapse fully replaced blocks after the one hosting the preview.
      doc.nodesBetween(from, to, (node, pos) => {
        if (pos > from && pos + node.nodeSize - 1 <= to) {
          items.push(Decoration.node(pos, pos + node.nodeSize, { class: name }))
        }
        return false
      })
    }
  }
  if (replace) items.push(Decoration.widget(from, output, { side: -1 }))
  editor.view.dispatch(tr.setMeta(writingPreview, DecorationSet.create(doc, items)))
}

export function clearPreview(editor: Editor) {
  if (!editor.isDestroyed) {
    editor.view.dispatch(editor.state.tr.setMeta(writingPreview, DecorationSet.empty))
  }
}
