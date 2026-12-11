import type { MathMode } from '@/lib/chat'
import { normalizeMathDelimiters } from '@/lib/markdown/helpers'
import type { SourceSpan } from '@/lib/tiptap/inline-source'
import { editorKit } from '@/lib/tiptap/kit'
import { serializeDocumentToMarkdown } from '@/lib/tiptap/serialize'
import { Editor } from '@tiptap/core'
import { Fragment, type Mark, type Node, type Schema, Slice } from '@tiptap/pm/model'

import { buildTextPositions } from '../editor/text-positions'
import { normalizeSelectionText } from '../message-edit-selection'
import type { RewordSelection } from './selection'

/** Reuses the message editor's position map with an exact rendered offset. */
export function replaceRewordSelection(
  target: RewordSelection,
  replacement: string,
  math: MathMode,
): string | undefined {
  const editor = new Editor({
    element: null,
    extensions: editorKit({
      math,
      tables: true,
      sourceLinks: true,
      trailingLines: false,
    }),
    content: math === 'off' ? target.original : normalizeMathDelimiters(target.original),
    contentType: 'markdown',
  })
  try {
    const needle = normalizeSelectionText(target.selection)
    const { docText, posMap, spans } = buildTextPositions(editor)
    if (!needle || !docText.startsWith(needle, target.offset)) return
    const from = posMap[target.offset]
    const to = posMap[target.offset + needle.length - 1] + 1
    const { doc, tr, schema } = editor.state
    const start = doc.resolve(from)
    const marks = start.marksAcross(doc.resolve(to)) ?? []
    const inline = start.parent.type.spec.code || !/[\r\n]/.test(replacement)
    const slice = inline
      ? new Slice(Fragment.from(schema.text(replacement, marks)), 0, 0)
      : rewriteSlice(schema, splitFormattedLines(doc, spans, from, to, replacement),
        marks)
    return serializeDocumentToMarkdown(editor, tr.replace(from, to, slice).doc)
  } finally {
    editor.destroy()
  }
}

/** Balances source delimiters at each paragraph boundary introduced by the rewrite. */
function splitFormattedLines(
  doc: Node,
  spans: SourceSpan[],
  from: number,
  to: number,
  replacement: string,
) {
  const formatting = spans.filter((span) => span.format !== 'heading')
  const start = formatting.filter((span) =>
    span.contentFrom <= from && from < span.contentTo
  )
  const end = formatting.filter((span) => span.contentFrom < to && to <= span.contentTo)
  const shared = start.filter((span) => end.includes(span))
  const open = (items: SourceSpan[]) =>
    items
      .map((span) => doc.textBetween(span.from, span.contentFrom)).join('')
  const close = (items: SourceSpan[]) =>
    [...items].reverse()
      .map((span) => doc.textBetween(span.contentTo, span.to)).join('')
  const paragraphs = replacement.replace(/\r\n?/g, '\n').split(/\n(?:[\t ]*\n)+/)
  if (paragraphs.length === 1) return paragraphs
  return paragraphs.map((text, i) => {
    if (i === 0) return text.trimEnd() + close(start)
    if (i === paragraphs.length - 1) return open(end) + text.trimStart()
    return open(shared) + text.trim() + close(shared)
  })
}

function rewriteSlice(schema: Schema, paragraphs: string[], marks: readonly Mark[]) {
  const { paragraph, hardBreak } = schema.nodes
  const blocks = paragraphs.map((text) => {
    const inline = text.split('\n').flatMap((line, index) => [
      ...(index ? [hardBreak.create()] : []),
      ...(line ? [schema.text(line, marks)] : []),
    ])
    return paragraph.create(null, inline)
  })
  return new Slice(Fragment.fromArray(blocks), 1, 1)
}
