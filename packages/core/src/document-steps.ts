import { Schema } from 'prosemirror-model'
import { Step, Transform } from 'prosemirror-transform'
import type { Block } from './documents'
import { visualizeInput } from './types/visualize'

const uid = { default: null }
const block = { group: 'block', attrs: { uid } }
const inline = { ...block, content: 'inline*' }
const list = { ...block, content: 'listItem+' }
const cell = {
  content: 'block+',
  attrs: {
    colspan: { default: 1 },
    rowspan: { default: 1 },
    colwidth: { default: null },
    align: { default: null },
  },
}

/** Storage grammar shared by the client diff and the server step checker. */
const schema = new Schema({
  nodes: {
    doc: { content: 'block+' },
    text: { group: 'inline' },
    hardBreak: { inline: true, group: 'inline' },
    paragraph: inline,
    heading: {
      ...inline,
      attrs: { uid, level: { default: 1 }, sourceLevel: { default: null } },
    },
    codeBlock: {
      ...block,
      code: true,
      content: 'text*',
      marks: '',
      attrs: { uid, language: { default: null } },
    },
    blockquote: { ...block, content: 'block+' },
    horizontalRule: block,
    bulletList: list,
    orderedList: {
      ...list,
      attrs: { uid, start: { default: 1 }, type: { default: null } },
    },
    listItem: { content: 'paragraph block*', attrs: { uid } },
    table: { ...block, content: 'tableRow+' },
    tableRow: { content: '(tableCell | tableHeader)+' },
    tableCell: cell,
    tableHeader: cell,
    documentEmbed: {
      ...block,
      atom: true,
      attrs: { uid, source: {}, kind: {}, title: {} },
    },
  },
  marks: {
    bold: {},
    italic: {},
    strike: {},
    underline: {},
    code: { excludes: '_' },
    link: {
      attrs: {
        href: {},
        target: { default: null },
        rel: { default: null },
        class: { default: null },
        title: { default: null },
      },
    },
  },
})

function parse(blocks: Block[]) {
  const doc = schema.nodeFromJSON({ type: 'doc', content: blocks })
  doc.check()
  return doc
}

/** Read literal paragraph text before a caret, excluding generated Markdown markers. */
export function caretText(block: Block, offset: number) {
  const doc = parse([block])
  if (offset < 0 || offset > doc.content.size) throw new Error('Invalid caret offset')
  const point = doc.resolve(offset)
  if (!point.parent.isTextblock) return ''
  return doc.textBetween(Math.max(point.start(), offset - 128), offset, '\n', '\n')
}

/** Use the smallest replace step that exactly reproduces the changed window. */
export function encodeStep(before: Block[], after: Block[]) {
  if (!before.length || !after.length) return
  const doc = parse(before)
  const next = parse(after)
  const start = doc.content.findDiffStart(next.content)
  const end = doc.content.findDiffEnd(next.content)
  if (start === null || !end) return
  const overlap = Math.max(0, start - Math.min(end.a, end.b))
  const tr = new Transform(doc).replace(start, end.a + overlap,
    next.slice(start, end.b + overlap))
  if (tr.steps.length !== 1 || !tr.doc.eq(next)) return
  // Preserve new extension attributes until both sides know their schema.
  const equal = JSON.stringify(after) === JSON.stringify(next.toJSON().content)
  return equal ? JSON.stringify(tr.steps[0].toJSON()) : undefined
}

export function applyStep(before: Block[], encoded: string): Block[] {
  const step = Step.fromJSON(schema, JSON.parse(encoded))
  const { doc, failed } = step.apply(parse(before))
  if (!doc || failed) throw new Error('Invalid document step')
  doc.check()
  return doc.toJSON().content
}

function validAttrs(node: Block) {
  const attrs = node.attrs ?? {}
  if (node.type === 'documentEmbed') {
    const { kind, title, source } = attrs
    if (typeof title !== 'string' || typeof source !== 'string') return false
    if (kind === 'widget') {
      return visualizeInput.safeParse({ title, html: source }).success
    }
    return ['audio', 'video', 'image', 'file'].includes(kind)
      && /^(https?:\/\/|asset:)/i.test(source)
  }
  if (
    node.type === 'heading'
    && (!Number.isInteger(attrs.level) || attrs.level < 1 || attrs.level > 6)
  ) return false
  if (node.type === 'tableCell' || node.type === 'tableHeader') {
    for (const count of [attrs.colspan, attrs.rowspan]) {
      if (count != null && (!Number.isInteger(count) || count < 1 || count > 1000)) {
        return false
      }
    }
  }
  return !node.marks?.some(mark =>
    mark.type === 'link'
    && (typeof mark.attrs?.href !== 'string'
      || /^(javascript|vbscript|data):/i.test(mark.attrs.href.replace(/\s/g, '')))
  )
}

export function validBlocks(blocks: Block[]) {
  if (!Array.isArray(blocks)) return false
  if (!blocks.length) return true
  try {
    parse(blocks)
    const seen = new Set<string>()
    function valid(node: Block, depth: number): boolean {
      if (depth > 64 || !validAttrs(node)) return false
      const id = node.attrs?.uid
      if (!depth || id != null) {
        if (typeof id !== 'string' || !id || id.length > 128 || seen.has(id)) return false
        seen.add(id)
      }
      return !node.content || node.content.every(child => valid(child, depth + 1))
    }
    return blocks.every(node => valid(node, 0))
  } catch {
    return false
  }
}
