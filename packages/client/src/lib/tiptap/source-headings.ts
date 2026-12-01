import type { Node as NodeExtension } from '@tiptap/core'
import type { Node } from '@tiptap/pm/model'
import type { Transaction } from '@tiptap/pm/state'
import { Mapping } from '@tiptap/pm/transform'

function markerLevel(text: string): number | undefined {
  return /^(#{1,6})[ \t]/.exec(text)?.[1].length
}

function importedSourceLevel(element: HTMLElement): number | null {
  const level = markerLevel(element.textContent ?? '')
  return level && element.dataset.sourceLevel === String(level) ? level : null
}

/** Keeps the heading prefix in editable text and serializes it exactly once. */
export function sourceHeading(extension: NodeExtension): NodeExtension {
  return extension.extend({
    addAttributes() {
      return {
        ...this.parent?.(),
        sourceLevel: {
          default: null,
          keepOnSplit: false,
          parseHTML: importedSourceLevel,
          renderHTML: ({ sourceLevel }) =>
            sourceLevel ? { 'data-source-level': sourceLevel } : {},
        },
      }
    },
    parseMarkdown(token, helpers) {
      const level = token.depth ?? 1
      const content = helpers.parseInline(token.tokens ?? [])
      if (!this.options.levels.includes(level)) {
        return helpers.createNode('paragraph', undefined, content)
      }
      return helpers.createNode('heading', { level, sourceLevel: level }, [
        { type: 'text', text: '#'.repeat(level) + ' ' },
        ...content,
      ])
    },
    renderMarkdown: (node, helpers) =>
      helpers.renderChildren(node.content ?? []),
  })
}

/** Returns the size of the editable ATX marker. */
export function headingPrefixSize(node: Node): number {
  if (node.type.name !== 'heading' || !node.attrs.sourceLevel) return 0
  const level = textMarkerLevel(node)
  return level ? level + 1 : 0
}

function textMarkerLevel(node: Node): number | undefined {
  const end = Math.min(7, node.content.size)
  return markerLevel(node.textBetween(0, end, '', '\ufffc'))
}

type HeadingChanges = {
  before: Node
  forward: Mapping
  backward: Mapping
  editedMarkers: WeakSet<Node>
}

/** Carries heading syntax through block joins, splits, and native commands. */
export function updateSourceHeadings(
  tr: Transaction,
  before: Node,
  transactions: readonly Transaction[],
  editedMarkers: WeakSet<Node>,
): void {
  const forward = new Mapping()
  for (const change of transactions) forward.appendMapping(change.mapping)
  const changes = { before, forward, backward: forward.invert(), editedMarkers }
  removeObsoletePrefixes(tr, changes)
  normalizeSourceHeadings(tr, changes)
}

function removeObsoletePrefixes(tr: Transaction, changes: HeadingChanges): void {
  changes.before.descendants((node, at) => {
    const size = headingPrefixSize(node)
    if (!size) return !node.isTextblock
    const start = changes.forward.mapResult(at + 1)
    if (start.deletedAfter) return false
    const pos = tr.mapping.map(start.pos)
    const { parent, parentOffset } = tr.doc.resolve(pos)
    if (!parent.isTextblock || parent === node) return false

    const boundary = tr.mapping.map(changes.forward.map(at))
    const joined = tr.doc.resolve(boundary).parent.isTextblock
    const converted = parent.type.name !== 'heading' && parentOffset === 0
    if (!joined && !converted) return false

    const end = Math.min(parentOffset + size, parent.content.size)
    if (parent.textBetween(parentOffset, end) === node.textBetween(0, size)) {
      tr.delete(pos, pos + size)
    }
    return false
  })
}

function synchronizeLevel(
  tr: Transaction,
  pos: number,
  node: Node,
  level: number,
): void {
  tr.setNodeMarkup(pos, tr.doc.type.schema.nodes.heading, {
    ...node.attrs,
    level,
    sourceLevel: level,
  })
}

function normalizeSourceHeadings(tr: Transaction, changes: HeadingChanges) {
  const mapStart = tr.mapping.maps.length
  const beforeNormalization = tr.mapping.invert()
  tr.doc.descendants((node, at) => {
    if (!node.isTextblock) return
    const pos = tr.mapping.slice(mapStart).map(at)
    const start = beforeNormalization.map(at + 1)
    const origin = changes.backward.mapResult(start)
    const $old = origin.deletedAfter
      ? undefined
      : changes.before.resolve(origin.pos)
    if ($old?.parent === node) return false
    const repairingMarker = $old && changes.editedMarkers.has($old.parent)
    if (node.type.name === 'paragraph' && repairingMarker) {
      const level = textMarkerLevel(node)
      if (level) synchronizeLevel(tr, pos, node, level)
      else changes.editedMarkers.add(node)
      return false
    }
    if (node.type.name !== 'heading') return false

    // A native split carries the heading type across but only the first
    // block keeps the original marker. Direct marker edits keep its boundary.
    const split =
      $old?.parent.type === node.type &&
      $old.parentOffset >= headingPrefixSize($old.parent) &&
      changes.forward.map($old.before()) !== start - 1
    normalizeHeading(tr, pos, node, split, changes?.editedMarkers)
    return false
  })
}

function normalizeHeading(
  tr: Transaction,
  pos: number,
  node: Node,
  split: boolean,
  editedMarkers: WeakSet<Node>,
): void {
  const { level, sourceLevel } = node.attrs
  if (split || level !== sourceLevel) {
    const marker = tr.doc.type.schema.text('#'.repeat(level) + ' ')
    const size = headingPrefixSize(node)
    const replacesPrefix = !split && size > 0 && size === sourceLevel + 1
    tr.replaceWith(pos + 1, pos + 1 + (replacesPrefix ? size : 0), marker)
    synchronizeLevel(tr, pos, node, level)
    return
  }

  const edited = textMarkerLevel(node)
  if (!edited) {
    tr.setNodeMarkup(pos, tr.doc.type.schema.nodes.paragraph)
    editedMarkers.add(tr.doc.nodeAt(pos)!)
  } else if (edited !== level) {
    synchronizeLevel(tr, pos, node, edited)
  }
}
