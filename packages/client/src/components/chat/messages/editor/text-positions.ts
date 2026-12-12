import { collectSourceSpans, sourceDelimiterRanges, type SourceSpan } from '@/lib/tiptap/inline-source'
import type { Editor } from '@tiptap/core'

import { normalizeSelectionText } from '../message-edit-selection'

/**
 * Maps each non-whitespace character of the doc to its ProseMirror position,
 * applying the same normalization the rendered markdown uses.
 */
export function buildTextPositions(editor: Editor): {
  docText: string
  posMap: number[]
  spans: SourceSpan[]
} {
  const { doc } = editor.state
  const spans = editor.markdown ? collectSourceSpans(doc, editor.markdown) : []
  const hiddenPositions = new Set<number>()
  for (const range of sourceDelimiterRanges(spans)) {
    for (let pos = range.from; pos < range.to; pos++) hiddenPositions.add(pos)
  }
  let docText = ''
  const posMap: number[] = []

  doc.descendants((node, pos) => {
    if (node.isText && node.text) {
      for (let i = 0; i < node.text.length; i++) {
        const char = node.text[i]
        if (!/\s/.test(char) && !hiddenPositions.has(pos + i)) {
          docText += normalizeSelectionText(char)
          posMap.push(pos + i)
        }
      }
    }
  })

  return { docText, posMap, spans }
}
