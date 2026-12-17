import type { Node as NodeExtension } from '@tiptap/core'
import type { Node } from '@tiptap/pm/model'
import type { Transaction } from '@tiptap/pm/state'

const headingMarker = /^(#{1,6})[ \t]/

/** Allows a heading to temporarily carry its editable ATX marker. */
export function sourceHeading(extension: NodeExtension): NodeExtension {
  return extension.extend({
    addAttributes() {
      return {
        ...this.parent?.(),
        sourceLevel: { default: null, keepOnSplit: false, rendered: false },
      }
    },
    renderMarkdown(node, helpers, context) {
      if (!node.attrs?.sourceLevel) return this.parent?.(node, helpers, context) ?? ''
      return helpers.renderChildren(node.content ?? [])
    },
  })
}

/** Returns the currently valid marker size in a revealed heading. */
export function headingPrefixSize(node: Node): number {
  if (node.type.name !== 'heading' || !node.attrs.sourceLevel) return 0
  return headingMarker.exec(node.textContent)?.[0].length ?? 0
}

/** Synchronizes the rendered level or removes the temporary heading source. */
export function updateHeadingSource(
  tr: Transaction,
  pos: number,
  collapse: boolean,
  current?: Node,
) {
  const node = current ?? tr.doc.nodeAt(pos)!
  const size = headingPrefixSize(node)
  if (!size) {
    tr.setNodeMarkup(pos, tr.doc.type.schema.nodes.paragraph)
    return
  }

  if (collapse) tr.delete(pos + 1, pos + 1 + size)
  const sourceLevel = collapse ? null : node.attrs.sourceLevel
  if (node.attrs.level !== size - 1 || node.attrs.sourceLevel !== sourceLevel) {
    tr.setNodeMarkup(pos, undefined, { ...node.attrs, sourceLevel, level: size - 1 })
  }
}
