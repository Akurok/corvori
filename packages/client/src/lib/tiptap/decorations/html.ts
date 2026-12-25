import { renderSanitizedHtml } from '@/lib/markdown/html'
import { findHtmlSpans, isWholeHtml } from '@/lib/markdown/html-scan'
import { containsPreviewRow, hidePreviewRows, mapPreviewSpans, multilinePreviews, type PreviewRows } from '@/lib/tiptap/decorations/preview-lines'
import { sourcePresentation } from '@/lib/tiptap/extensions/source-history'
import type { SourceSpan } from '@/lib/tiptap/inline-source'
import { sourceCodeRanges } from '@/lib/tiptap/source-context'
import { Extension } from '@tiptap/core'
import type { Node } from '@tiptap/pm/model'
import type { EditorState, Selection } from '@tiptap/pm/state'
import { Plugin, PluginKey, TextSelection } from '@tiptap/pm/state'
import { Decoration, DecorationSet } from '@tiptap/pm/view'

type HtmlPluginState = {
  spans: Span[]
  revealSig: string
  decorations: DecorationSet
}

const htmlKey = new PluginKey<HtmlPluginState>('htmlDecoration')

/** Previews raw HTML in the editor. */
export const HtmlDecoration = Extension.create({
  name: 'htmlDecoration',

  addProseMirrorPlugins() {
    return [
      new Plugin<HtmlPluginState>({
        key: htmlKey,
        state: {
          init: (_, state) => {
            const spans = collectSpans(state.doc)
            return {
              spans,
              revealSig: revealSignature(spans, state.selection),
              decorations: buildDecorations(state.doc, spans, state.selection),
            }
          },
          apply: (tr, prev, _old, state) => {
            if (!tr.docChanged && !tr.selectionSet) return prev

            if (tr.docChanged && tr.getMeta(sourcePresentation)) {
              const { spans, boundaryInserted } = mapPreviewSpans(
                prev.spans,
                tr.mapping,
              )
              const revealSig = revealSignature(spans, state.selection)
              if (revealSig === prev.revealSig && !boundaryInserted) {
                return {
                  spans,
                  revealSig,
                  decorations: prev.decorations.map(tr.mapping, tr.doc),
                }
              }
              return {
                spans,
                revealSig,
                decorations: buildDecorations(state.doc, spans, state.selection),
              }
            }

            // Re-walk the doc only when its content changed
            const spans = tr.docChanged ? collectSpans(state.doc) : prev.spans
            const revealSig = revealSignature(spans, state.selection)
            if (!tr.docChanged && revealSig === prev.revealSig) return prev

            return {
              spans,
              revealSig,
              decorations: buildDecorations(state.doc, spans, state.selection),
            }
          },
        },
        props: {
          decorations: (state) => htmlKey.getState(state)?.decorations,
        },
      }),
    ]
  },
})

type Span = {
  from: number
  to: number
  html: string
  block: boolean
  rows?: PreviewRows['rows']
}

/** Whether vertical navigation should enter this preview's source. */
export function isHtmlPreviewBlock(state: EditorState, pos: number): boolean {
  const node = state.doc.nodeAt(pos)
  if (!node?.isTextblock) return false
  return htmlKey.getState(state)?.spans.some((span) =>
    span.block && containsPreviewRow(span, pos, node.nodeSize)
  ) ?? false
}

const hasHtmlTrigger = (text: string) => text.includes('<')

/** Walks the doc for every HTML span, independent of the current selection. */
function collectSpans(doc: Node): Span[] {
  const multiline = multilinePreviews(doc, findHtmlSpans, hasHtmlTrigger)
  const spans: Span[] = multiline.map((span) => ({ ...span, block: true }))
  const rows = multiline.length
    ? new Set(multiline.flatMap((span) => span.rows.map(({ pos }) => pos)))
    : null
  let code: SourceSpan[] | undefined

  doc.descendants((node, pos) => {
    // Skip HTML inside code blocks
    if (node.type.spec.code) return false
    if (!node.isBlock || !node.inlineContent || rows?.has(pos)) return
    if (!hasHtmlTrigger(node.textContent)) return false

    // A block that is entirely one element renders as a block preview
    const text = node.textBetween(0, node.content.size, '\n', '\n')
    if (!text.includes('<')) return false
    if (isWholeHtml(text)) {
      spans.push({
        from: pos + 1,
        to: pos + 1 + node.content.size,
        html: text.trim(),
        block: true,
      })
      return false
    }

    code ??= sourceCodeRanges(doc)
    for (const segment of inlineSegments(node, pos, code)) {
      for (const span of findHtmlSpans(segment.text)) {
        spans.push({
          from: segment.positions[span.start],
          to: segment.positions[span.end],
          html: span.html,
          block: false,
        })
      }
    }

    return false
  })

  return spans
}

type Segment = { text: string; positions: number[] }

/**
 * A block's inline content flattened into scannable runs, each mapping every
 * character back to its position.
 */
function inlineSegments(
  node: Node,
  pos: number,
  code: SourceSpan[],
): Segment[] {
  const segments: Segment[] = []
  let text = ''
  let positions: number[] = []
  let end = 0

  function flush() {
    if (text) segments.push({ text, positions: [...positions, end] })
    text = ''
    positions = []
  }

  node.content.forEach((child, offset) => {
    const from = pos + 1 + offset

    if (child.isText && child.text && !isCode(child)) {
      for (let i = 0; i < child.text.length; i++) {
        const at = from + i
        if (code.some((range) => at >= range.from && at < range.to)) {
          flush()
          continue
        }
        positions.push(at)
        text += child.text[i]
        end = at + 1
      }
    } else if (child.type.name === 'hardBreak') {
      positions.push(from)
      text += '\n'
      end = from + child.nodeSize
    } else {
      flush()
    }
  })
  flush()

  return segments
}

function isCode(node: Node): boolean {
  return node.marks.some((mark) => mark.type.spec.code)
}

/** A span's source is revealed when the selection is within/adjacent to it. */
function isRevealed(span: Span, selection: Selection): boolean {
  if (selection.from > span.to || selection.to < span.from) return false
  if (selection.from <= span.from && selection.to >= span.to) return false
  return true
}

function revealSignature(spans: Span[], selection: Selection): string {
  let sig = ''
  for (let i = 0; i < spans.length; i++) {
    if (isRevealed(spans[i], selection)) sig += `${i},`
  }
  return sig
}

function buildDecorations(
  doc: Node,
  spans: Span[],
  selection: Selection,
): DecorationSet {
  const decorations: Decoration[] = []
  for (const span of spans) {
    if (isRevealed(span, selection)) continue
    // Markup that renders to nothing keeps its source, which would otherwise
    // be hidden behind an empty preview
    const html = renderSanitizedHtml(span.html)
    if (!html) continue
    const first = span.rows?.[0]
    const end = first ? first.pos + first.size - 1 : span.to
    if (end > span.from) decorations.push(hideSource(span.from, end))
    decorations.push(...hidePreviewRows(span.rows))
    decorations.push(renderWidget(span, html))
  }
  return DecorationSet.create(doc, decorations)
}

function hideSource(from: number, to: number): Decoration {
  return Decoration.inline(from, to, { class: 'html-source' })
}

function renderWidget(span: Span, html: string): Decoration {
  const length = span.to - span.from
  return Decoration.widget(
    span.from,
    (view, getPos) => {
      const dom = document.createElement('span')
      dom.className = span.block
        ? 'html-preview html-preview-block'
        : 'html-preview'
      dom.contentEditable = 'false'
      dom.innerHTML = html
      // Clicking the preview drops the caret into the span to edit its source
      dom.addEventListener('mousedown', (event) => {
        event.preventDefault()
        const pos = getPos()
        if (pos == null) return
        const live = htmlKey.getState(view.state)?.spans.find((item) => item.from === pos)
        const target = live?.to ?? Math.min(pos + length, view.state.doc.content.size)
        view.dispatch(
          view.state.tr.setSelection(
            TextSelection.create(view.state.doc, target),
          ),
        )
        view.focus()
      })
      return dom
    },
    { side: -1, key: `${span.block ? 'b' : 'i'}:${span.html}`, ignoreSelection: true },
  )
}
