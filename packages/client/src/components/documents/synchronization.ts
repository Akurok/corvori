import { type Block, blockId, mergeBlocks } from '@cv/core/documents'
import type { Editor } from '@tiptap/core'
import type { Node } from '@tiptap/pm/model'
import { TextSelection, type Transaction } from '@tiptap/pm/state'
import type { Draft } from './draft'

function point(doc: Node, position: number) {
  const at = doc.resolve(position)
  if (!at.depth) return
  return { uid: at.node(1).attrs.uid, offset: position - at.before(1) }
}

export function positionOf(doc: Node, uid: string, offset = 1) {
  let result: number | undefined
  doc.forEach((node, start) => {
    if (node.attrs.uid === uid) result = start + Math.min(offset, node.nodeSize - 1)
  })
  return result
}

type Match = { node: Node; pos: number }

/** Leave equal spans untouched so remote changes on both sides preserve undo mappings. */
function patchWindow(tr: Transaction, next: Node) {
  const prior = new Map<string, Match>()
  tr.doc.forEach((node, pos) => prior.set(node.attrs.uid, { node, pos }))
  let oldStart = 0
  let newStart = 0
  const gaps: { a: number; b: number; c: number; d: number }[] = []
  function gap(oldEnd: number, newEnd: number) {
    if (oldStart !== oldEnd || newStart !== newEnd) {
      gaps.push({ a: oldStart, b: oldEnd, c: newStart, d: newEnd })
    }
  }
  next.forEach((node, pos) => {
    const match = prior.get(node.attrs.uid)
    if (!match || match.pos < oldStart || !match.node.eq(node)) return
    gap(match.pos, pos)
    oldStart = match.pos + node.nodeSize
    newStart = pos + node.nodeSize
  })
  gap(tr.doc.content.size, next.content.size)
  for (const { a, b, c, d } of gaps.reverse()) {
    const before = tr.doc.content.cut(a, b)
    const after = next.content.cut(c, d)
    const start = before.findDiffStart(after)
    if (start === null) continue
    const end = before.findDiffEnd(after)!
    const overlap = Math.max(0, start - Math.min(end.a, end.b))
    tr.replace(a + start, a + end.a + overlap, next.slice(c + start, c + end.b + overlap))
  }
}

/** Apply external updates as minimal edits outside the local undo history. */
export function reconcile(editor: Editor, blocks: Block[]) {
  const { doc, tr, schema, selection } = editor.state
  const next = schema.nodeFromJSON({ type: 'doc', content: blocks })
  const start = doc.content.findDiffStart(next.content)
  if (start === null) return
  const end = doc.content.findDiffEnd(next.content)!
  const anchor = point(doc, selection.anchor)
  const head = point(doc, selection.head)
  patchWindow(tr, next)
  if (anchor && head && (start === 0 || end.a === doc.content.size)) {
    const from = positionOf(tr.doc, anchor.uid, anchor.offset)
    const to = positionOf(tr.doc, head.uid, head.offset)
    if (from !== undefined && to !== undefined) {
      tr.setSelection(TextSelection.between(tr.doc.resolve(from), tr.doc.resolve(to)))
    }
  }
  editor.view.dispatch(tr.setMeta('addToHistory', false).setMeta('preventUpdate', true))
}

export function rebaseDraft(local: Draft, remote: Block[]) {
  const ids = new Set(remote.map(blockId))
  // A split can move a boundary block into the neighbouring chunk.
  if (local.base.length && !local.base.some(block => ids.has(blockId(block)))) return
  return mergeBlocks(local.base, local.blocks, remote)
}
