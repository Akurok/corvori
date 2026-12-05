import type { Editor } from '@tiptap/react'
import remarkGfm from 'remark-gfm'
import remarkParse from 'remark-parse'
import { unified } from 'unified'

const pasteParser = unified().use(remarkParse).use(remarkGfm)
const BLANK_LINE = /\n[\t ]*\n/
const EDGE_BREAK = /^[\t ]*\n|\n[\t ]*$/

/** Preserves pasted blank lines when the composer collapses block gaps. */
function expandPastedBlockGaps(markdown: string): string {
  if (!BLANK_LINE.test(markdown) && !EDGE_BREAK.test(markdown)) return markdown

  const { children } = pasteParser.parse(markdown)
  let result = ''
  let end = 0
  for (const { position } of children) {
    const start = position?.start.offset
    const nextEnd = position?.end.offset
    if (start === undefined || nextEnd === undefined) continue
    const gap = markdown.slice(end, start)
    result += end === 0 || BLANK_LINE.test(gap) ? doubleNewlines(gap) : gap
    result += markdown.slice(start, nextEnd)
    end = nextEnd
  }
  return result + doubleNewlines(markdown.slice(end))
}

function doubleNewlines(gap: string): string {
  return gap.replaceAll('\n', '\n\n')
}

/** Whether the clipboard contains a slice written by an editor. */
function hasEditorSlice(event: ClipboardEvent): boolean {
  const html = event.clipboardData?.getData('text/html')
  return !!html?.includes('data-pm-slice')
}

/** Pasted plain text, or null when the default paste should run instead. */
export function multilinePasteText(
  editor: Editor,
  event: ClipboardEvent,
): string | null {
  if (editor.state.selection.$from.parent.type.spec.code) return null
  if (hasEditorSlice(event)) return null
  const text = event.clipboardData?.getData('text/plain')
  if (!text || !/\r|\n/.test(text)) return null
  return text.replace(/\r\n?/g, '\n')
}

/**
 * Paste handler for editors that collapse paragraph spacing by serializing
 * blocks with single newlines (composer).
 *
 * @returns true when it handled the paste.
 */
export function pasteCollapsedText(
  editor: Editor,
  event: ClipboardEvent,
): boolean {
  const text = multilinePasteText(editor, event)
  if (text === null) return false

  editor.commands.insertContent(expandPastedBlockGaps(text), {
    contentType: 'markdown',
  })
  return true
}

/**
 * Paste handler for editors that preserve paragraph spacing.
 *
 * @returns true when it handled the paste.
 */
export function pasteTextLines(editor: Editor, event: ClipboardEvent): boolean {
  const text = multilinePasteText(editor, event)
  if (text === null) return false

  editor.commands.insertContent(text, { contentType: 'markdown' })
  return true
}
