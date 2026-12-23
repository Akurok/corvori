import remarkGfm from 'remark-gfm'
import remarkParse from 'remark-parse'
import remarkStringify from 'remark-stringify'
import { unified } from 'unified'
import { visit } from 'unist-util-visit'

const markdown = unified().use(remarkParse).use(remarkGfm).freeze()
const writer = markdown().use(remarkStringify).freeze()

type MarkdownNode = {
  type: string
  value?: string
  alt?: string | null
  children?: MarkdownNode[]
}

type MarkdownPreview = { prose: string; code: string }

/** Extracts visible text and retains the first code block as a fallback. */
export function readMarkdownPreview(text: string): MarkdownPreview {
  const preview = { prose: '', code: '' }
  preview.prose = readNode(markdown.parse(text), preview).trim()
  return preview
}

/** Returns visible Markdown text, including fenced code, for plain-text surfaces. */
export function markdownPlainText(text: string): string {
  return readNode(markdown.parse(text)).trim() || text.trim()
}

/** Limits visible text before serializing complete Markdown constructs. */
export function limitMarkdownPreview(source: string, length: number): string {
  if (source.length <= length) return source

  const tree = markdown.parse(source)
  const definitions = tree.children.filter((node) => node.type === 'definition')
  trimMarkdownChildren(tree, { remaining: length })

  const references = new Set<string>()
  visit(tree, ['linkReference', 'imageReference'] as const, (node) => {
    references.add(node.identifier)
  })
  tree.children.push(...definitions.filter((node) => references.has(node.identifier)))

  const excerpt = writer.stringify(tree).trimEnd()
  // Bound the stored size even when a short label links to a very long URL.
  if (excerpt.length <= 4 * length) return excerpt
  const value = limitPreview(readNode(tree), length)
  return writer.stringify({
    type: 'root',
    children: [{ type: 'paragraph', children: [{ type: 'text', value }] }],
  }).trimEnd()
}

function trimMarkdownChildren(node: MarkdownNode, budget: { remaining: number }) {
  if (!node.children) return

  node.children = node.children.filter((child) => {
    if (budget.remaining <= 0) return false
    if (child.type === 'definition' || child.type === 'html') return false

    if (child.children?.length) {
      trimMarkdownChildren(child, budget)
      return child.children.length > 0
    }

    const text = child.value ?? child.alt ?? ''
    const length = budget.remaining
    budget.remaining -= Math.max(text.length, 1)
    if (text.length <= length) return true

    const excerpt = text.slice(0, length - 1).replace(/[\uD800-\uDBFF]$/, '').trimEnd()
    if (child.value !== undefined) child.value = `${excerpt}…`
    else child.alt = `${excerpt}…`
    return true
  })
}

function readNode(node: MarkdownNode, preview?: MarkdownPreview): string {
  switch (node.type) {
    case 'code':
      if (!preview) return node.value ?? ''
      preview.code ||= node.value?.trim() ?? ''
      return ''
    case 'text':
    case 'inlineCode':
      return node.value ?? ''
    case 'image':
    case 'imageReference':
      return node.alt ?? ''
    case 'break':
      return '\n'
    default:
      return (
        node.children
          ?.map((child) => readNode(child, preview))
          .join(childSeparator(node.type)) ?? ''
      )
  }
}

function childSeparator(type: string) {
  switch (type) {
    case 'root':
    case 'blockquote':
    case 'list':
    case 'listItem':
    case 'table':
      return '\n'
    case 'tableRow':
      return ' '
    default:
      return ''
  }
}

/** Collapses whitespace and limits a preview without splitting a surrogate pair. */
export function limitPreview(text: string, length: number): string {
  return text
    .trim()
    .replace(/\s+/g, ' ')
    .slice(0, length)
    .replace(/[\uD800-\uDBFF]$/, '')
    .trimEnd()
}
