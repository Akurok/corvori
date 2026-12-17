import { findHtmlSpans } from '@/lib/markdown/html-scan'
import { scanInterpreterSyntax } from '@/lib/tiptap/interpreter-syntax'
import type { PositionRange } from '@/lib/tiptap/lines'
import { headingPrefixSize } from '@/lib/tiptap/source-headings'
import { linkLabelRange } from '@/lib/tiptap/source-links'
import type { MarkdownToken } from '@tiptap/core'
import type { MarkdownManager } from '@tiptap/markdown'
import type { Node, ResolvedPos } from '@tiptap/pm/model'

export const SOURCE_DELIMITERS = {
  bold: '**',
  italic: '*',
  strike: '~~',
  code: '`',
} as const

export type SourceFormat = keyof typeof SOURCE_DELIMITERS

export type SourceSpan = {
  format: SourceFormat | 'link' | 'heading'
  from: number
  to: number
  contentFrom: number
  contentTo: number
  href?: string
  title?: string | null
  linkStyle?: string
}

/** Returns the delimiter characters, including code span padding. */
export function sourceDelimiterRanges(spans: SourceSpan[]): PositionRange[] {
  return spans.flatMap((span) => {
    const opening = { from: span.from, to: span.contentFrom }
    return span.format === 'heading'
      ? [opening]
      : [opening, { from: span.contentTo, to: span.to }]
  })
}

type InlineLexer = { tokenizeInline: (source: string) => MarkdownToken[] }
const TOKEN_FORMATS: Record<string, SourceFormat> = {
  strong: 'bold',
  em: 'italic',
  del: 'strike',
  codespan: 'code',
}

/** Checks whether a native mark has an editable Markdown representation. */
export function isSourceFormat(name: string): name is SourceFormat {
  return Object.hasOwn(SOURCE_DELIMITERS, name)
}

/** Tokenizes with the editor's configured lexer, including its math policy. */
export function inlineTokens(
  manager: MarkdownManager,
  text: string,
): MarkdownToken[] {
  return (manager as unknown as InlineLexer).tokenizeInline(text)
}

function delimiterSize(token: MarkdownToken): number {
  if (token.type === 'strong') return 2
  if (token.type === 'codespan') {
    return /^`+/.exec(token.raw ?? '')?.[0].length ?? 1
  }
  if (token.type === 'del') return /^~+/.exec(token.raw ?? '')?.[0].length ?? 2
  return 1
}

const blockSpanCache = new WeakMap<
  MarkdownManager,
  WeakMap<Node, readonly SourceSpan[]>
>()

const INLINE_SOURCE_TRIGGER = /[*_~`[<@]|(?:https?|ftp):\/\/|www\./i

/** Checks whether text can contain any inline Markdown source syntax. */
export function hasInlineSourceTrigger(text: string): boolean {
  return Boolean(text) && INLINE_SOURCE_TRIGGER.test(text)
}

/** Finds supported formatting with offsets into the original source. */
export function scanInlineSource(
  manager: MarkdownManager,
  text: string,
): SourceSpan[] {
  if (!hasInlineSourceTrigger(text)) return []
  const spans: SourceSpan[] = []
  walkTokens(manager, inlineTokens(manager, text), 0, spans)
  if (!spans.length) return spans

  const protectedRanges: PositionRange[] = []
  if (text.includes('<')) {
    for (const span of findHtmlSpans(text)) {
      protectedRanges.push({ from: span.start, to: span.end })
    }
  }
  if (text.includes('#') || text.includes('{{')) {
    for (const token of scanInterpreterSyntax(text)) {
      if (token.kind === 'code') {
        protectedRanges.push({ from: token.from, to: token.to })
      }
    }
  }
  if (!protectedRanges.length) return spans

  return spans.filter(
    (span) =>
      !protectedRanges.some(
        (range) => span.from >= range.from && span.to <= range.to,
      ),
  )
}

/** Caches inline source spans per immutable block node and MarkdownManager. */
export function scanBlockSource(
  manager: MarkdownManager,
  node: Node,
): readonly SourceSpan[] {
  let byNode = blockSpanCache.get(manager)
  if (!byNode) {
    byNode = new WeakMap()
    blockSpanCache.set(manager, byNode)
  }
  let spans = byNode.get(node)
  if (!spans) {
    spans = scanInlineSource(manager, sourceBlockText(node))
    byNode.set(node, spans)
  }
  return spans
}

function walkTokens(
  manager: MarkdownManager,
  tokens: MarkdownToken[],
  start: number,
  spans: SourceSpan[],
): void {
  let offset = start
  for (const token of tokens) {
    const raw = token.raw ?? ''
    const format = TOKEN_FORMATS[token.type ?? '']
    if (format && format !== 'code' && raw.includes('\n')) {
      let lineStart = offset
      for (const line of raw.split('\n')) {
        walkTokens(manager, inlineTokens(manager, line), lineStart, spans)
        lineStart += line.length + 1
      }
    } else if (format) {
      const size = delimiterSize(token)
      const body = raw.slice(size, -size)
      const paddedCode = format === 'code'
        && body.startsWith(' ')
        && body.endsWith(' ')
        && body.trim().length > 0
      const padding = paddedCode ? 1 : 0
      spans.push({
        format,
        from: offset,
        to: offset + raw.length,
        contentFrom: offset + size + padding,
        contentTo: offset + raw.length - size - padding,
      })
      if (format !== 'code') {
        walkTokens(manager, token.tokens ?? [], offset + size, spans)
      }
    } else if (token.type === 'link') {
      walkLink(manager, token, offset, spans)
    }
    offset += raw.length
  }
}

function walkLink(
  manager: MarkdownManager,
  token: MarkdownToken,
  offset: number,
  spans: SourceSpan[],
): void {
  const raw = token.raw ?? ''
  const linkStyle = raw.startsWith('<') ? 'angle' : raw.startsWith('[') ? null : 'bare'
  const label = linkLabelRange(token)
    ?? (linkStyle === 'bare' ? { from: 0, to: raw.length } : null)
  if (!label || (linkStyle === 'angle' && !isMarkdownAutolink(raw))) return
  spans.push({
    format: 'link',
    href: token.href,
    title: token.title,
    linkStyle: linkStyle ?? undefined,
    from: offset,
    to: offset + raw.length,
    contentFrom: offset + label.from,
    contentTo: offset + label.to,
  })

  if (!raw.startsWith('[')) return
  const labelSource = raw.slice(label.from, label.to)
  const tokens = labelSource === token.text
    ? (token.tokens ?? [])
    : inlineTokens(manager, labelSource)
  walkTokens(manager, tokens, offset + label.from, spans)
}

/** Leaves XML namespace tags literal rather than treating them as URL schemes. */
export function isMarkdownAutolink(raw: string): boolean {
  return /^<(?:[a-z][a-z\d+.-]*:\/\/|mailto:|[^<>\s]+@)/i.test(raw)
}

/** Reads a text block without losing offsets at hard breaks or inline atoms. */
export function sourceBlockText(node: Node): string {
  return node.textBetween(0, node.content.size, '', '\n')
}

/** Detects inline source code for keyboard rules and competing previews. */
export function inSourceCode(
  $pos: ResolvedPos,
  manager?: MarkdownManager,
): boolean {
  if ($pos.marks().some((mark) => mark.type.spec.code)) return true
  if (!manager || !$pos.parent.isTextblock || $pos.parent.type.spec.code) {
    return false
  }
  return scanBlockSource(manager, $pos.parent).some(
    (span) =>
      span.format === 'code'
      && $pos.parentOffset >= span.contentFrom
      && $pos.parentOffset <= span.contentTo,
  )
}

/** Maps a block's source spans to document positions. Unchanged blocks reuse their parse. */
export function collectSourceSpans(
  doc: Node,
  manager: MarkdownManager,
  cache = new WeakMap<Node, SourceSpan[]>(),
): SourceSpan[] {
  const spans: SourceSpan[] = []
  doc.descendants((node, pos) => {
    if (node.type.spec.code) return false
    if (!node.isTextblock) return
    let local = cache.get(node)
    if (!local) {
      const scanned = scanBlockSource(manager, node)
      const prefix = headingPrefixSize(node)
      local = prefix
        ? [
          {
            format: 'heading',
            from: 0,
            contentFrom: prefix,
            contentTo: node.content.size,
            to: node.content.size,
          },
          ...scanned,
        ]
        : [...scanned]
      cache.set(node, local)
    }
    for (const span of local) {
      const base = pos + 1
      spans.push({
        ...span,
        from: base + span.from,
        to: base + span.to,
        contentFrom: base + span.contentFrom,
        contentTo: base + span.contentTo,
      })
    }
    return false
  })
  return spans
}
