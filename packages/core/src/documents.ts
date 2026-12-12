import type { JSONContent } from '@tiptap/core'
import { generateId } from './utils/id'

export type Block = JSONContent
export const CHUNK_BYTES = 128 * 1024
export const encoder = new TextEncoder()

export function blockId(block: Block): string {
  return block.attrs?.uid
}

export function blockText(block: Block): string {
  if (block.type === 'hardBreak') return '\n'
  const separator = block.type === 'doc' ? '\n\n' : ''
  return block.text ?? block.content?.map(blockText).join(separator) ?? ''
}

/** A blank line starts a new paragraph. A single newline stays inside the block. */
export function proseContent(text: string) {
  return text.replace(/\r\n?/g, '\n').split('\n\n').map(part =>
    part.split('\n').flatMap((line, index) => {
      const nodes: Block[] = index ? [{ type: 'hardBreak' }] : []
      if (line) nodes.push({ type: 'text', text: line })
      return nodes
    })
  )
}

export function paragraph(text = '', uid = generateId()): Block {
  return {
    type: 'paragraph',
    attrs: { uid },
    ...(text && { content: [{ type: 'text', text }] }),
  }
}

export function chunkBlocks(blocks: Block[]) {
  const groups: Block[][] = []
  let current: Block[] = []
  let bytes = 2
  for (const block of blocks) {
    const size = encoder.encode(JSON.stringify(block)).length + 1
    if (current.length && bytes + size > CHUNK_BYTES) {
      groups.push(current)
      current = []
      bytes = 2
    }
    current.push(block)
    bytes += size
  }
  if (current.length) groups.push(current)
  return groups
}

export function describeBlocks(blocks: Block[]) {
  let words = 0
  let characters = 0
  const headings: { uid: string; title: string }[] = []
  for (const block of blocks) {
    const text = blockText(block)
    characters += text.length
    words += text.match(/\S+/gu)?.length ?? 0
    if (block.type === 'heading') {
      headings.push({ uid: blockId(block), title: text.slice(0, 120) })
    }
  }
  return { words, characters, headings, count: blocks.length }
}

export function sameBlock(a?: Block, b?: Block) {
  return a === b || JSON.stringify(a) === JSON.stringify(b)
}

function splice(base: string, value: string) {
  let start = 0
  let end = base.length
  let tail = value.length
  while (start < end && base[start] === value[start]) start++
  while (end > start && tail > start && base[end - 1] === value[tail - 1]) {
    end--
    tail--
  }
  return { start, end, value: value.slice(start, tail) }
}

/** Rebase independent prose edits, including two inserts at a shared caret. */
function mergeText(base: Block, local: Block, remote: Block): Block | undefined {
  for (const block of [base, local, remote]) {
    if (block.type !== base.type || (block.content?.length ?? 0) > 1) return
    const child = block.content?.[0]
    if (child && (child.type !== 'text' || child.marks?.length)) return
    if (JSON.stringify(block.attrs) !== JSON.stringify(base.attrs)) return
  }
  const original = blockText(base)
  const left = splice(original, blockText(local))
  const right = splice(original, blockText(remote))
  const [first, second] = left.end <= right.start ? [left, right] : [right, left]
  if (first.end > second.start) return
  const text = original.slice(0, first.start) + first.value
    + original.slice(first.end, second.start) + second.value + original.slice(second.end)
  return { ...base, content: text ? [{ type: 'text', text }] : [] }
}

/** Three-way merge by stable block identity. Conflicts preserve the local draft. */
export function mergeBlocks(
  base: Block[],
  local: Block[],
  remote: Block[],
): Block[] | undefined {
  const originals = new Map(base.map(block => [blockId(block), block]))
  const theirs = new Map(remote.map(block => [blockId(block), block]))
  const ours = new Map(local.map(block => [blockId(block), block]))
  const ids = (blocks: Block[]) =>
    blocks.map(blockId).filter(id => originals.has(id) && theirs.has(id) && ours.has(id))
      .join(',')
  const moved = ids(local) !== ids(base)
  if (moved && ids(remote) !== ids(base) && ids(remote) !== ids(local)) return
  const merged = new Map([...theirs, ...ours])
  for (const [id, original] of originals) {
    const oursBlock = ours.get(id)
    const theirsBlock = theirs.get(id)
    let result = oursBlock
    if (sameBlock(oursBlock, original)) result = theirsBlock
    else if (!sameBlock(theirsBlock, original) && !sameBlock(oursBlock, theirsBlock)) {
      if (!oursBlock || !theirsBlock) return
      result = mergeText(original, oursBlock, theirsBlock)
      if (!result) return
    }
    if (result) merged.set(id, result)
    else merged.delete(id)
  }
  const order = (moved ? local : remote).map(blockId).filter(id => merged.has(id))
  const present = new Set(order)
  let pos = 0
  for (const block of (moved ? remote : local)) {
    const id = blockId(block)
    if (!merged.has(id)) continue
    if (present.has(id)) {
      if (order[pos] !== id) pos = order.indexOf(id)
    } else order.splice(pos, 0, id)
    pos++
  }
  return order.map(id => merged.get(id)!)
}

export function chunkWindow(heights: number[], scroll: number, viewport: number) {
  let start = 0
  let top = 0
  while (start + 1 < heights.length && top + heights[start] < scroll) {
    top += heights[start++]
  }
  let end = start
  while (end < heights.length && top < scroll + viewport) top += heights[end++]
  return { start: Math.max(0, start - 1), end: Math.min(heights.length, end + 1) }
}
