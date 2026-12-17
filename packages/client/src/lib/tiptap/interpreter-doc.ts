import type { Node } from '@tiptap/pm/model'

/**
 * A document flattened to the plain text the interpreter sees, plus a map from
 * each character to its ProseMirror position.
 */
export type DocText = { text: string; positions: number[] }

const docTextCache = new WeakMap<Node, DocText>()

/** Flattens text blocks into a cached DocText keyed by immutable document node. */
export function collectDocText(doc: Node): DocText {
  const cached = docTextCache.get(doc)
  if (cached) return cached

  const parts: string[] = []
  const positions: number[] = []
  let first = true

  doc.descendants((node, pos) => {
    if (node.type.name === 'codeBlock') return false
    if (!node.isTextblock) return

    if (!first) {
      parts.push('\n')
      positions.push(pos)
    }
    first = false
    appendInline(parts, positions, node, pos)
    return false
  })

  const result: DocText = { text: parts.join(''), positions }
  docTextCache.set(doc, result)
  return result
}

/** The global text offset for a ProseMirror position. */
export function offsetAt(map: DocText, pmPos: number): number {
  const { positions } = map
  let lo = 0
  let hi = positions.length
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    if (positions[mid] < pmPos) lo = mid + 1
    else hi = mid
  }
  return lo
}

/** Maps a `[from, to)` text range to a ProseMirror `[start, end)` range. */
export function toPmRange(
  positions: number[],
  from: number,
  to: number,
): [number, number] | null {
  if (to <= from || from >= positions.length) return null
  const end = Math.min(to, positions.length)
  return [positions[from], positions[end - 1] + 1]
}

/** Appends a text block's inline content, hard breaks becoming newlines. */
function appendInline(
  parts: string[],
  positions: number[],
  node: Node,
  pos: number,
): void {
  node.descendants((child, childPos) => {
    const base = pos + 1 + childPos
    if (child.isText && child.text) {
      parts.push(child.text)
      for (let i = 0; i < child.text.length; i++) {
        positions.push(base + i)
      }
    } else if (child.type.name === 'hardBreak') {
      parts.push('\n')
      positions.push(base)
    }
  })
}
