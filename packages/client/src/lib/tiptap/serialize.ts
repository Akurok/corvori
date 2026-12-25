import { formatMarkdown, trimLineEnds } from '@/lib/markdown/format'
import { collapseSourceDocument } from '@/lib/tiptap/source-normalize'
import type { JSONContent } from '@tiptap/core'
import type { MarkdownManager } from '@tiptap/markdown'
import type { Fragment, Node, Slice } from '@tiptap/pm/model'
import type { Editor } from '@tiptap/react'

/** Renders a hard break as a newline. */
export const leafText = (node: Node) => node.type.name === 'hardBreak' ? '\n' : ''

const isParagraph = (node: Node) => node.type.name === 'paragraph'
const isBlank = (node: Node) => isParagraph(node) && node.content.size === 0

const blockMarkdownCache = new WeakMap<MarkdownManager, WeakMap<Node, string>>()

/** Caches single-block Markdown serialization by immutable ProseMirror node. */
function serializeBlock(manager: MarkdownManager, node: Node): string {
  let byNode = blockMarkdownCache.get(manager)
  if (!byNode) {
    byNode = new WeakMap()
    blockMarkdownCache.set(manager, byNode)
  }
  const cached = byNode.get(node)
  if (cached !== undefined) return cached
  const serialized = manager.serialize({ type: 'doc', content: [node.toJSON()] })
  byNode.set(node, serialized)
  return serialized
}

/** Preserves explicit blank lines and separates other blocks as Markdown. */
function renderDocument(editor: Editor, content: Fragment): string {
  const manager = editor.markdown!
  if (manager.instance.defaults.breaks) {
    return manager.serialize(asDocument(editor, content).toJSON())
  }
  let markdown = ''
  let previous: Node | undefined
  let proseStart = 0
  content.forEach((node) => {
    const block = serializeBlock(manager, node)
    if (previous) {
      const afterProse = isParagraph(previous) && !isBlank(previous)
      markdown += afterProse && node.type.name === 'heading'
        ? headingSeparator(manager, markdown.slice(proseStart), block)
        : blockSeparator(previous, node, block)
      if (!afterProse) proseStart = markdown.length
    }
    markdown += block
    previous = node
  })
  return markdown
}

function blockSeparator(before: Node, after: Node, markdown: string): string {
  if (isBlank(before) || isBlank(after)) return '\n'
  if (before.type.name === 'heading' && isParagraph(after)) return '\n'
  if (!isParagraph(before)) return '\n\n'
  if (isParagraph(after) || canInterruptParagraph(after, markdown)) return '\n'
  return '\n\n'
}

/** A literal HTML block can consume a following heading until a blank line. */
function headingSeparator(
  manager: MarkdownManager,
  prose: string,
  heading: string,
): string {
  const last = manager.instance.lexer(prose + '\n' + heading).at(-1)
  return last?.type === 'heading' ? '\n' : '\n\n'
}

/** Requires a nonempty first item and a starting number of 1 for ordered lists. */
function canInterruptParagraph(node: Node, markdown: string): boolean {
  const { name } = node.type
  const isList = name === 'bulletList' || name === 'orderedList'
  return isList && /^(?:[-+*]|1[.)])[ \t]+\S/.test(markdown)
}

/** Serializes the current document or a snapshot of it for storage. */
export function serializeDocumentToMarkdown(editor: Editor, doc?: Node): string {
  return formatMarkdown(renderDocument(editor, (doc ?? editor.state.doc).content))
}

/**
 * Serializes a copied selection the way the editor stores its content, so that
 * pasting it anywhere else keeps its markdown and any literal html. Unlike a
 * stored document, the selection keeps the whitespace at its edges.
 */
export function serializeSliceToMarkdown(
  editor: Editor,
  slice: Slice,
): string {
  const { content } = slice
  if (isWithinCode(slice)) {
    return content.textBetween(0, content.size, '\n', leafText)
  }

  const doc = asDocument(editor, content)
  return trimLineEnds(renderDocument(editor, doc.content))
}

/** Whether the selection sits inside a single code block. */
function isWithinCode(slice: Slice): boolean {
  return (
    slice.content.childCount === 1
    && slice.openStart > 0
    && slice.openEnd > 0
    && !!slice.content.firstChild?.type.spec.code
  )
}

/** A copied fragment wrapped back into a document, ready to serialize. */
function asDocument(editor: Editor, content: Fragment): Node {
  const { schema } = editor
  const paragraph = schema.nodes.paragraph
  // A selection within one text block holds inline content on its own
  const wrapped = content.firstChild?.isInline && paragraph
    ? paragraph.create(null, content)
    : content
  return schema.topNodeType.create(null, wrapped)
}

/** Parses markdown into a document for the editor's schema. */
export function parseEditorMarkdown(
  editor: Editor,
  markdown: string,
): JSONContent {
  return editor.markdown!.parse(markdown)
}

/** Replaces the editor content with the given markdown. */
export function setEditorMarkdown(editor: Editor, markdown: string): void {
  const content = markdown ? parseEditorMarkdown(editor, markdown) : ''
  editor.commands.setContent(content)
}

/** Captures the same document shape regardless of where the caret is. */
export function readMarkdownDocument(editor: Editor, doc = editor.state.doc): Node {
  return editor.markdown ? collapseSourceDocument(doc, editor.markdown) : doc
}
