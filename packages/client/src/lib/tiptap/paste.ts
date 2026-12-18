import { literalLines } from '@/lib/tiptap/lines'
import { Slice } from '@tiptap/pm/model'
import type { EditorView } from '@tiptap/pm/view'
import type { Editor } from '@tiptap/react'

/** Inserts the clipboard text without parsing Markdown or applying paste rules. */
export function pastePlainText(
  view: EditorView,
  event: ClipboardEvent,
  slice: Slice,
): true {
  const clipboard = event.clipboardData
  const text = clipboard?.getData('text/plain')
  if (!text && clipboard?.getData('text/html')) return true

  // Use the clipboard text directly to preserve consecutive line breaks.
  const { state } = view
  const content = text ? new Slice(literalLines(state.schema, text), 1, 1) : slice
  if (content.size) {
    view.dispatch(
      state.tr.replaceSelection(content)
        .setMeta('preventAutolink', true)
        .setMeta('literalSource', true)
        .setMeta('paste', true)
        .scrollIntoView(),
    )
  }
  return true
}

/** Whether the clipboard contains a slice written by an editor. */
function hasEditorSlice(event: ClipboardEvent): boolean {
  const html = event.clipboardData?.getData('text/html')
  return !!html?.includes('data-pm-slice')
}

/** Reads external text while leaving editor slices and code to ProseMirror. */
function externalPasteText(editor: Editor, event: ClipboardEvent): string | null {
  if (editor.state.selection.$from.parent.type.spec.code) return null
  if (hasEditorSlice(event)) return null
  const text = event.clipboardData?.getData('text/plain')
  return text?.replace(/\r\n?/g, '\n') || null
}

/** Reads multiline external text for the Composer's attachment-sharing hook. */
export function multilinePasteText(editor: Editor, event: ClipboardEvent): string | null {
  const text = externalPasteText(editor, event)
  return text?.includes('\n') ? text : null
}

/** Parses multiline Markdown and inline image source like a loaded document. */
export function pasteMarkdownText(editor: Editor, event: ClipboardEvent): boolean {
  const text = externalPasteText(editor, event)
  if (!text || (!text.includes('\n') && !text.includes('!['))) return false

  const { state, view, schema } = editor
  const doc = schema.nodeFromJSON(editor.markdown!.parse(text))
  // Keep table rows, headings, lists, and fenced code as complete blocks.
  const open = (node: typeof doc.firstChild) => node?.type.name === 'paragraph' ? 1 : 0
  const slice = new Slice(doc.content, open(doc.firstChild), open(doc.lastChild))
  if (!slice.size) return false
  // Markdown is already parsed. TipTap's plain-text paste rules would relink image URLs.
  view.dispatch(
    state.tr.replaceSelection(slice)
      .setMeta('preventAutolink', true)
      .setMeta('paste', true)
      .scrollIntoView(),
  )
  return true
}
