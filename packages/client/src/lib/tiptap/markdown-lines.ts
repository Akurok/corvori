import type { JSONContent, MarkdownToken } from '@tiptap/core'
import type { MarkdownManager } from '@tiptap/markdown'

type InlineParser = {
  parseInlineTokens: (tokens: MarkdownToken[]) => JSONContent[]
  tokenizeInline: (source: string) => MarkdownToken[]
}

const LINE_MARKS = new Set(['em', 'strong', 'del'])

/** Prevents a closing delimiter on a later line from opening inline formatting. */
export function keepMarksOnOneLine(target: MarkdownManager): void {
  const parser = target as unknown as InlineParser
  const parseInlineTokens = parser.parseInlineTokens
  parser.parseInlineTokens = function(tokens) {
    const lines = tokens.flatMap((token) => {
      if (!LINE_MARKS.has(token.type ?? '') || !token.raw?.includes('\n')) {
        return [token]
      }
      return token.raw
        .split('\n')
        .flatMap((line, index) => [
          ...(index ? [{ type: 'text', raw: '\n', text: '\n' }] : []),
          ...this.tokenizeInline(line),
        ])
    })
    return parseInlineTokens.call(this, lines)
  }
}

const normalizedDocs = new WeakSet<JSONContent>()

/** Splits legacy prose breaks without changing marks or the first paragraph ID. */
export function normalizeParagraphLines(doc: JSONContent): JSONContent
export function normalizeParagraphLines(doc?: JSONContent): JSONContent | undefined
export function normalizeParagraphLines(doc?: JSONContent): JSONContent | undefined {
  if (!doc) return doc
  if (normalizedDocs.has(doc)) return doc
  const normalized = normalizeBlock(doc)[0]
  normalizedDocs.add(normalized)
  return normalized
}

function normalizeBlock(node: JSONContent): JSONContent[] {
  if (!node.content) return [node]
  if (node.type !== 'paragraph') {
    let changed = false
    const content: JSONContent[] = []
    for (const child of node.content) {
      const next = normalizeBlock(child)
      if (next.length !== 1 || next[0] !== child) changed = true
      content.push(...next)
    }
    return changed ? [{ ...node, content }] : [node]
  }

  const lines: JSONContent[][] = [[]]
  for (const child of node.content) {
    if (child.type === 'hardBreak') {
      lines.push([])
    } else if (child.type === 'text' && child.text) {
      child.text.split(/\r\n?|\n/).forEach((text, index) => {
        if (index) lines.push([])
        if (text) lines.at(-1)!.push({ ...child, text })
      })
    } else {
      lines.at(-1)!.push(child)
    }
  }

  if (lines.length === 1) return [node]
  return lines.map((content, index) => ({
    ...node,
    ...(index > 0 && node.attrs?.uid && { attrs: { ...node.attrs, uid: null } }),
    content,
  }))
}
