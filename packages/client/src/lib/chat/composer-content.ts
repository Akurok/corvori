import {
  leafText,
  serializeDocumentToMarkdown,
  setEditorMarkdown,
} from '@/lib/tiptap/serialize'
import { SHELL_PREFIX, parseShellCommand } from '@cv/core/shell/command'
import { Fragment, type Node, type Schema, Slice } from '@tiptap/pm/model'
import type { Editor } from '@tiptap/react'

/** Reads a shell invocation, including its prefix, from a leading paragraph. */
export function composerShellText(doc: Node): string | null {
  if (doc.firstChild?.type.name !== 'paragraph') return null
  if (!doc.firstChild.firstChild?.text?.startsWith(SHELL_PREFIX)) return null

  const text = doc.textBetween(0, doc.content.size, '\n', leafText)
  return parseShellCommand(text) === null ? null : text
}

/** Preserves the shell source when sending messages. */
export function serializeComposerContent(editor: Editor): string {
  return (
    composerShellText(editor.state.doc) ?? serializeDocumentToMarkdown(editor)
  )
}

/** Restores composer text, interpreting shell commands literally. */
export function setComposerContent(editor: Editor, content: string): void {
  if (parseShellCommand(content) === null) {
    setEditorMarkdown(editor, content)
    return
  }

  const { schema } = editor
  const doc = schema.topNodeType.create(null, literalLines(schema, content))
  editor.chain().setMeta('preventAutolink', true).setMeta('literalSource', true).setContent(doc).run()
}

/** Inserts clipboard text literally if the resulting message is a shell command. */
export function pasteComposerShellText(editor: Editor, text: string): boolean {
  if (!text) return false

  const { doc, schema } = editor.state
  const leadingText = doc.firstChild?.firstChild?.text
  if (
    !text.startsWith(SHELL_PREFIX) &&
    !leadingText?.startsWith(SHELL_PREFIX)
  ) {
    return false
  }

  const slice = new Slice(literalLines(schema, text), 1, 1)
  const tr = editor.state.tr.replaceSelection(slice)
  if (!tr.docChanged || composerShellText(tr.doc) === null) return false

  editor.view.dispatch(tr.setMeta('preventAutolink', true).setMeta('literalSource', true).scrollIntoView())
  return true
}

/** Creates editable paragraphs without applying Markdown syntax. */
function literalLines(schema: Schema, text: string): Fragment {
  return Fragment.fromArray(text.split(/\r\n?|\n/).map((line) =>
    schema.nodes.paragraph.create(null, line ? schema.text(line) : null)
  ))
}
