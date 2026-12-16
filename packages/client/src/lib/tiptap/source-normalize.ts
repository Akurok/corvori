import { isSourceFormat, scanInlineSource, SOURCE_DELIMITERS, sourceBlockText, sourceDelimiterRanges } from '@/lib/tiptap/inline-source'
import type { PositionRange } from '@/lib/tiptap/lines'
import { updateHeadingSource } from '@/lib/tiptap/source-headings'
import { linkSourceSuffix } from '@/lib/tiptap/source-links'
import type { MarkdownManager } from '@tiptap/markdown'
import type { Mark, Node } from '@tiptap/pm/model'
import { EditorState, type Selection, TextSelection, type Transaction } from '@tiptap/pm/state'

export const SOURCE_MARK = 'markdownSource'

type StyledRange = PositionRange & { mark: Mark }
type Marker = { at: number; text: string; closing: boolean; order: number }

/** Treats nested and overlapping marks as one editable Markdown span. */
function styledGroups(node: Node, start: number): StyledRange[][] {
  const ranges: StyledRange[] = []
  const active = new Map<string, StyledRange>()
  node.forEach((child, offset) => {
    const from = start + offset
    for (const [name, range] of active) {
      if (!range.mark.isInSet(child.marks)) active.delete(name)
    }
    for (const mark of child.isText ? child.marks : []) {
      const name = mark.type.name
      if (!isSourceFormat(name) && name !== 'link') continue
      if (name === 'link' && mark.attrs.linkStyle === 'bare') continue
      const current = active.get(name)
      if (current) current.to = from + child.nodeSize
      else {
        const range = { from, to: from + child.nodeSize, mark }
        active.set(name, range)
        ranges.push(range)
      }
    }
  })
  const groups: StyledRange[][] = []
  let end = -1
  for (const range of ranges) {
    if (range.from >= end) groups.push([])
    groups.at(-1)!.push(range)
    end = Math.max(end, range.to)
  }
  return groups
}

function wrappers(range: StyledRange, doc: Node): [string, string] {
  const { name } = range.mark.type
  const { delimiter, href, title, codePadding, linkStyle } = range.mark.attrs
  if (name === 'link') {
    if (linkStyle === 'angle') return ['<', '>']
    return ['[', linkSourceSuffix(href ?? '', title)]
  }
  if (name === 'code') {
    const text = doc.textBetween(range.from, range.to)
    if (delimiter && !text.includes(delimiter)) {
      const tick = delimiter + (codePadding ? ' ' : '')
      return [tick, (codePadding ? ' ' : '') + delimiter]
    }
    const runs = text.match(/`+/g) ?? []
    const ticks = '`'.repeat(Math.max(0, ...runs.map((run) => run.length)) + 1)
    const pad = /^`|`$|^ .+ $/.test(text) && text.trim() ? ' ' : ''
    return [ticks + pad, pad + ticks]
  }
  const syntax = delimiter ?? SOURCE_DELIMITERS[name as keyof typeof SOURCE_DELIMITERS]
  return [syntax, syntax]
}

function touches(selection: Selection, from: number, to: number) {
  return selection.from < to && selection.to > from
}

function insertMarkedSource(tr: Transaction, group: StyledRange[]) {
  const type = tr.doc.type.schema.marks[SOURCE_MARK]
  const markers: Marker[] = []
  for (const range of group) {
    const [open, close] = wrappers(range, tr.doc)
    markers.push({ at: range.from, text: open, closing: false, order: markers.length })
    markers.push({ at: range.to, text: close, closing: true, order: markers.length })
    tr.removeMark(range.from, range.to, range.mark)
  }
  // At shared positions outer delimiters enclose inner ones.
  const sorted = markers.sort((a, b) =>
    b.at - a.at || Number(a.closing) - Number(b.closing)
    || (a.closing ? a.order - b.order : b.order - a.order)
  )
  const { anchor, head } = tr.selection
  for (const { at, text } of sorted) {
    tr.insert(at, tr.doc.type.schema.text(text, [type.create()]))
  }
  const from = group[0].from
  const to = Math.max(...group.map((range) => range.to))
    + markers.reduce((n, m) => n + m.text.length, 0)
  tr.addMark(from, to, type.create())
  const map = (pos: number) =>
    sorted.reduce(
      (next, marker) =>
        next + (marker.at < pos || (marker.at === pos && marker.closing)
          ? marker.text.length
          : 0),
      pos,
    )
  tr.setSelection(TextSelection.create(tr.doc, map(anchor), map(head)))
}

/** Returns source marked runs inside a text block, with document offsets. */
export function sourceRuns(node: Node, start: number): PositionRange[] {
  const ranges: PositionRange[] = []
  node.forEach((child, offset) => {
    if (!child.isText || !child.marks.some((mark) => mark.type.name === SOURCE_MARK)) {
      return
    }
    const from = start + offset
    const previous = ranges.at(-1)
    if (previous?.to === from) previous.to += child.nodeSize
    else ranges.push({ from, to: from + child.nodeSize })
  })
  return ranges
}

function collapseRun(tr: Transaction, range: PositionRange, manager: MarkdownManager) {
  const schema = tr.doc.type.schema
  const text = tr.doc.textBetween(range.from, range.to)
  const spans = scanInlineSource(manager, text)
  tr.removeMark(range.from, range.to, schema.marks[SOURCE_MARK])
  for (const span of spans) {
    const mark = schema.marks[span.format]
    if (!mark) continue
    const opening = text.slice(span.from, span.contentFrom)
    const attrs = span.format === 'link'
      ? { href: span.href, title: span.title, linkStyle: span.linkStyle }
      : {
        delimiter: opening.trim(),
        codePadding: span.format === 'code' ? opening.endsWith(' ') : null,
      }
    tr.addMark(range.from + span.contentFrom, range.from + span.contentTo,
      mark.create(attrs))
  }
  const delimiters = sourceDelimiterRanges(spans).sort((a, b) => b.from - a.from)
  for (const { from, to } of delimiters) tr.delete(range.from + from, range.from + to)
}

type SourcePolicy = {
  manager: MarkdownManager
  reveal?: boolean
  scanPlainText?: boolean
  revealRanges?: boolean
}

/** Collapses source outside the caret and reveals the nearby native marks. */
export function reconcileSource(tr: Transaction, policy: SourcePolicy): Transaction {
  const blocks: { node: Node; pos: number }[] = []
  tr.doc.descendants((node, pos) => {
    if (!node.isTextblock) return
    if (!node.type.spec.code) blocks.push({ node, pos })
    return false
  })
  for (const { node, pos } of blocks.reverse()) normalizeBlock(tr, node, pos, policy)
  return tr
}

function normalizeBlock(tr: Transaction, node: Node, pos: number, policy: SourcePolicy) {
  const start = pos + 1
  const end = start + node.content.size
  const { reveal, manager, scanPlainText } = policy
  const { selection } = tr
  const inside = reveal && selection instanceof TextSelection
    && (selection.empty
      ? start <= selection.from && selection.from <= end
      : policy.revealRanges && touches(selection, start, end))
  for (const range of sourceRuns(node, start).reverse()) {
    if (inside && touches(selection, range.from, range.to)) continue
    collapseRun(tr, range, manager)
    if (selection.empty && selection.from === range.to) tr.setStoredMarks([])
  }
  if (scanPlainText) activateTypedSource(tr, pos, policy, Boolean(inside))
  if (inside) {
    const groups = styledGroups(tr.doc.nodeAt(pos)!, start)
    for (const group of groups.reverse()) {
      if (
        touches(tr.selection, group[0].from, Math.max(...group.map((range) => range.to)))
      ) {
        insertMarkedSource(tr, group)
      }
    }
  }
  if (node.type.name === 'heading') normalizeHeading(tr, pos, Boolean(inside))
}

function activateTypedSource(
  tr: Transaction,
  pos: number,
  policy: SourcePolicy,
  inside: boolean,
) {
  const node = tr.doc.nodeAt(pos)!
  const type = tr.doc.type.schema.marks[SOURCE_MARK]
  const start = pos + 1
  const text = sourceBlockText(node)
  const spans = scanInlineSource(policy.manager, text)
  const occupied = [...sourceRuns(node, start), ...styledGroups(node, start).flat()]
  for (const span of spans.reverse()) {
    if (
      spans.some((outer) =>
        outer !== span && outer.from <= span.from && outer.to >= span.to
        && (outer.from < span.from || outer.to > span.to)
      )
    ) continue
    const delimiter = text[span.from]
    // A partially typed double or triple delimiter can lex as single emphasis.
    if (/[*_~`]/.test(delimiter) && text[span.from - 1] === delimiter) continue
    const range = { from: start + span.from, to: start + span.to }
    if (occupied.some((other) => other.from < range.to && range.from < other.to)) continue
    if (inside && touches(tr.selection, range.from, range.to)) {
      tr.addMark(range.from, range.to, type.create())
    } else {
      const atEnd = tr.selection.empty && tr.selection.from === range.to
      collapseRun(tr, range, policy.manager)
      if (atEnd) tr.setStoredMarks([])
    }
  }
}

function normalizeHeading(tr: Transaction, pos: number, inside: boolean) {
  const node = tr.doc.nodeAt(pos)!
  if (node.attrs.sourceLevel) {
    updateHeadingSource(tr, pos, !inside)
    return
  }
  if (!inside) return

  const { level } = node.attrs
  tr.setNodeMarkup(pos, undefined, { ...node.attrs, sourceLevel: level })
  tr.insert(pos + 1, tr.doc.type.schema.text('#'.repeat(level) + ' '))
}

/** Returns a snapshot with actual marks, suitable for persisted JSON drafts. */
export function collapseSourceDocument(
  doc: Node,
  manager: MarkdownManager,
  migrate = false,
): Node {
  if (!doc.type.schema.marks[SOURCE_MARK]) return doc
  const state = EditorState.create({ doc })
  return reconcileSource(state.tr, { manager, scanPlainText: migrate }).doc
}
