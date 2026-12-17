import { normalizeParagraphLines } from '@/lib/tiptap/markdown-lines'
import type { JSONContent } from '@tiptap/core'
import { Extension } from '@tiptap/core'

type EditableLinesOptions = {
  trimTrailingBlankLinesOnLoad: boolean
}

/** Gives loaded prose the same editable lines that Enter creates. */
export const EditableLines = Extension.create<EditableLinesOptions>({
  name: 'editableLines',
  // The Markdown extension must parse the initial content first
  priority: 50,
  addOptions() {
    return { trimTrailingBlankLinesOnLoad: false }
  },
  onBeforeCreate() {
    const { content } = this.editor.options
    if (content && typeof content !== 'string' && !Array.isArray(content)) {
      const initial = this.options.trimTrailingBlankLinesOnLoad
        ? trimTrailingBlankParagraphs(content)
        : content
      this.editor.options.content = normalizeParagraphLines(initial)
    }
  },
})

/** Removes empty paragraphs parsed from outside the message's final block. */
function trimTrailingBlankParagraphs(doc: JSONContent): JSONContent {
  const content = doc.content ?? []
  let end = content.length
  while (end > 0) {
    const node = content[end - 1]
    if (node.type !== 'paragraph' || node.content?.length) break
    end--
  }
  return end === content.length ? doc : { ...doc, content: content.slice(0, end) }
}
