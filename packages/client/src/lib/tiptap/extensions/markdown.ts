import { separateQuoteLines } from '@/lib/markdown/blockquote'
import { keepMarksOnOneLine, normalizeParagraphLines } from '@/lib/tiptap/markdown-lines'
import type { JSONContent, MarkdownToken } from '@tiptap/core'
import { Markdown as TiptapMarkdown, MarkdownManager } from '@tiptap/markdown'
import { Marked, type marked } from 'marked'

type TextEncoder = { encodeTextForMarkdown: (text: string) => string }

type TokenParser = {
  parseTokens: (
    tokens: MarkdownToken[],
    implicitParagraphs?: boolean,
  ) => JSONContent[]
  createImplicitEmptyParagraphsFromSpace: (
    token: MarkdownToken,
    previous: number,
    next: number,
  ) => JSONContent[]
}

type HtmlDetector = {
  isUnrecognizedHtml: (html: string) => boolean
}

/** Matches a run of two or more line breaks at the end of a token's raw text. */
const TRAILING_BLANK_LINES = /\n[^\S\n]*(?:\n[^\S\n]*)+$/

/**
 * Drops the serializer's text encoding to avoid persisting encoded html.
 * The encoding would otherwise corrupt the payload:
 * - `<tag>` becomes `&lt;tag&gt;`
 * - `run_id` becomes `run\_id`
 * - `C:\path` becomes `C:\\path`
 */
export function serializeTextLiterally(target: MarkdownManager): void {
  ;(target as unknown as TextEncoder).encodeTextForMarkdown = (text) => text
}

/**
 * Keeps HTML as literal text when parsing markdown to allow editors to preview
 * it (see `HtmlDecoration`).
 */
export function keepHtmlLiteral(target: MarkdownManager): void {
  ;(target as unknown as HtmlDetector).isUnrecognizedHtml = () => true
}

/**
 * Splits blank lines absorbed into a block token's `raw` back out into an
 * explicit `space` token, which is the only thing empty paragraphs are
 * reconstructed from.
 */
function extractAbsorbedBlankLines(tokens: MarkdownToken[]): MarkdownToken[] {
  return tokens.flatMap((token, index) => {
    // A following space token already carries the blank lines for this gap
    if (token.type === 'space' || tokens[index + 1]?.type === 'space') {
      return [token]
    }

    const raw: string = token.raw ?? ''
    const absorbed = raw.match(TRAILING_BLANK_LINES)
    if (!absorbed) return [token]

    const rawEnd = raw.length - absorbed[0].length
    const text = token.type === 'html' ? token.text?.trimEnd() : token.text
    return [
      { ...token, text, raw: raw.slice(0, rawEnd) },
      { type: 'space', raw: absorbed[0] } as MarkdownToken,
    ]
  })
}

/**
 * Restores the blank line that follows a block-level tag.
 *
 * This mirrors TipTap's upstream `9af2f2b1e`, which is not in a published
 * release yet at the time of writing this. It is idempotent, so it stays
 * harmless once that's released.
 */
export function recoverAbsorbedBlankLines(target: MarkdownManager): void {
  const parser = target as unknown as TokenParser
  const parseTokens = parser.parseTokens

  parser.parseTokens = function(
    this: TokenParser,
    tokens,
    implicitParagraphs,
  ) {
    return parseTokens.call(
      this,
      implicitParagraphs ? extractAbsorbedBlankLines(tokens) : tokens,
      implicitParagraphs,
    )
  }
}

// Patched on the prototype rather than the editor. Tiptap builds its manager
// and parses the editor's initial markdown in the same `onBeforeCreate`. An
// instance patched after that hook would miss the first parse entirely.
serializeTextLiterally(MarkdownManager.prototype)
keepHtmlLiteral(MarkdownManager.prototype)
recoverAbsorbedBlankLines(MarkdownManager.prototype)
keepMarksOnOneLine(MarkdownManager.prototype)

const parser = MarkdownManager.prototype as unknown as TokenParser
parser.createImplicitEmptyParagraphsFromSpace = function(
  this: MarkdownManager,
  token,
  previous,
  next,
) {
  const breaks = token.raw?.match(/\n/g)?.length ?? 0
  const separator = this.instance.defaults.breaks ? 2 : 1
  return blankParagraphs(breaks - (previous < 0 || next < 0 ? 0 : separator))
}

function blankParagraphs(count: number): JSONContent[] {
  return Array.from({ length: count }, () => ({ type: 'paragraph' }))
}

const parse = MarkdownManager.prototype.parse
MarkdownManager.prototype.parse = function(markdown) {
  const source = markdown.replace(/\r\n?/g, '\n')
  const trailing = source.match(/(?:\n[^\S\n]*)+$/)?.[0] ?? ''
  const body = source.slice(0, source.length - trailing.length)
  const doc = parse.call(this, separateQuoteLines(body))
  const blanks = blankParagraphs(trailing.split('\n').length - 1)
  if (blanks.length && !doc.content?.length) blanks.unshift({ type: 'paragraph' })
  const result = { ...doc, content: [...doc.content ?? [], ...blanks] }
  return this.instance.defaults.breaks ? result : normalizeParagraphLines(result)
}

/**
 * Markdown support that stores exactly what was typed, matching how assistant
 * authored content is persisted.
 *
 * Editors must import this rather than `@tiptap/markdown`'s extension to make
 * use of the patches above.
 */
export const Markdown = TiptapMarkdown.extend({
  addOptions() {
    return {
      ...this.parent?.(),
      // A shared lexer would retain tokenizers from the last editor that opened.
      marked: new Marked() as unknown as typeof marked,
    }
  },
})
