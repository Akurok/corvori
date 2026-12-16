import { scanInlineSource, sourceDelimiterRanges } from '@/lib/tiptap/inline-source'
import { headingPrefixSize } from '@/lib/tiptap/source-headings'
import { sourceRuns } from '@/lib/tiptap/source-normalize'
import type { MarkdownManager } from '@tiptap/markdown'
import type { Node } from '@tiptap/pm/model'
import type { Editor } from '@tiptap/core'

import { normalizeSelectionText } from '../message-edit-selection'

/**
 * Maps each non-whitespace character of the doc to its ProseMirror position,
 * applying the same normalization the rendered markdown uses.
 */
export function buildTextPositions(editor: Editor): {
  docText: string
  posMap: number[]
} {
  const { doc } = editor.state
  const delimiters = editor.markdown ? visibleSourceDelimiters(doc, editor.markdown) : []
  let docText = ''
  const posMap: number[] = []

  doc.descendants((node, pos) => {
    if (node.isText && node.text) {
      for (let i = 0; i < node.text.length; i++) {
        const char = node.text[i]
        if (!/\s/.test(char) && !delimiters.some(({ from, to }) => pos + i >= from && pos + i < to)) {
          docText += normalizeSelectionText(char)
          posMap.push(pos + i)
        }
      }
    }
  })

  return { docText, posMap }
}

/** Ignores editable syntax only while it is actually shown in the view. */
function visibleSourceDelimiters(doc: Node, manager: MarkdownManager) {
  const ranges: { from: number; to: number }[] = []
  doc.descendants((node, pos) => {
    if (!node.isTextblock) return
    const base = pos + 1
    const heading = headingPrefixSize(node)
    if (heading) ranges.push({ from: base, to: base + heading })
    for (const range of sourceRuns(node, base)) {
      const spans = scanInlineSource(manager, doc.textBetween(range.from, range.to))
      for (const { from, to } of sourceDelimiterRanges(spans)) {
        ranges.push({ from: range.from + from, to: range.from + to })
      }
    }
    return false
  })
  return ranges
}
