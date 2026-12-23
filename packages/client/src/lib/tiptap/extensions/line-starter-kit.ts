import { isMarkdownAutolink, isSourceFormat, SOURCE_DELIMITERS } from '@/lib/tiptap/inline-source'
import { sourceHeading } from '@/lib/tiptap/source-headings'
import { linkSourceSuffix } from '@/lib/tiptap/source-links'
import { getExtensionField, type JSONContent, type MarkdownToken, type Mark, type Node } from '@tiptap/core'
import { StarterKit } from '@tiptap/starter-kit'

/** Adds source spelling to native Markdown marks and editable heading levels. */
export const LineStarterKit = StarterKit.extend({
  addExtensions() {
    return (this.parent?.() ?? []).map((extension) => {
      if (extension.name === 'orderedList') return markdownOrderedList(markdownTaskMarkers(extension as Node))
      if (extension.name === 'bulletList') return markdownTaskMarkers(extension as Node)
      if (extension.name === 'heading') return sourceHeading(extension as Node)
      if (extension.type !== 'mark') return extension
      if (extension.name === 'link') {
        return sourceLink(extension as Mark)
      }
      return isSourceFormat(extension.name) ? sourceMark(extension as Mark) : extension
    })
  },
})

/** Keeps task markers editable in ordinary bullet and ordered lists. */
function markdownTaskMarkers(extension: Node): Node {
  return extension.extend({
    parseMarkdown(token, helpers) {
      const items = token.items?.map(keepTaskMarker)
      return this.parent?.({ ...token, items }, helpers) ?? []
    },
  })
}

function keepTaskMarker(item: MarkdownToken): MarkdownToken {
  const [first, ...rest] = item.tokens ?? []
  if (first?.type === 'checkbox') {
    // Tight lists emit a block-level checkbox ahead of the item's content.
    const [body, ...remaining] = rest
    const marker = checkboxText(first)
    if (body?.type === 'text' || body?.type === 'paragraph') {
      const tokens = body.tokens ?? [{ type: 'text', text: body.text }]
      const paragraph = { ...body, type: 'paragraph', tokens: [marker, ...tokens] }
      return { ...item, tokens: [paragraph, ...remaining] }
    }
    return { ...item, tokens: [{ type: 'paragraph', tokens: [marker] }, ...rest] }
  }

  const [checkbox, ...content] = first?.tokens ?? []
  if (checkbox?.type !== 'checkbox') return item
  const paragraph = { ...first, tokens: [checkboxText(checkbox), ...content] }
  return { ...item, tokens: [paragraph, ...rest] }
}

function checkboxText(token: MarkdownToken): MarkdownToken {
  return { type: 'text', text: token.raw }
}

/** Uses Marked's continuation indentation for numeric lists. */
function markdownOrderedList(extension: Node): Node {
  const tokenizer = getExtensionField(extension, 'markdownTokenizer')
  if (!tokenizer) return extension
  return extension.extend({
    markdownTokenizer: {
      ...tokenizer,
      tokenize(src, tokens, lexer) {
        if (/^ {0,3}\d+[.)][ \t]/.test(src)) return
        return tokenizer.tokenize(src, tokens, lexer)
      },
    },
  })
}

function sourceLink(extension: Mark): Mark {
  return extension.extend({
    addAttributes() {
      return { ...this.parent?.(), linkStyle: { default: null, rendered: false } }
    },
    parseMarkdown(token, helpers) {
      const raw = token.raw ?? ''
      if (raw.startsWith('<') && !isMarkdownAutolink(raw)) return { type: 'text', text: raw }
      const linkStyle = raw.startsWith('<') ? 'angle' : raw.startsWith('[') ? null : 'bare'
      return helpers.applyMark('link', helpers.parseInline(token.tokens ?? []), {
        href: token.href,
        title: token.title || null,
        linkStyle,
      })
    },
    renderMarkdown(node, helpers) {
      const text = helpers.renderChildren(node)
      if (node.attrs?.linkStyle === 'bare') return text
      if (node.attrs?.linkStyle === 'angle') return '<' + text + '>'
      return '[' + text + linkSourceSuffix(node.attrs?.href ?? '', node.attrs?.title)
    },
  })
}

/** Keeps the user's chosen asterisk, underscore, or tilde spelling. */
function sourceMark(extension: Mark): Mark {
  const name = extension.name
  return extension.extend({
    exitable: false,
    addInputRules: () => [],
    addPasteRules: () => [],
    addAttributes() {
      return {
        ...this.parent?.(),
        delimiter: { default: null, rendered: false },
        codePadding: { default: null, rendered: false },
      }
    },
    parseMarkdown(token, helpers) {
      if (name === 'code') {
        const raw = token.raw ?? ''
        const delimiter = /^`+/.exec(raw)?.[0]
        const padding = Boolean(delimiter && raw.slice(delimiter.length, -delimiter.length) !== token.text)
        return helpers.applyMark(name, [{ type: 'text', text: token.text ?? '' }], {
          delimiter,
          codePadding: padding,
        })
      }
      const size = name === 'bold' ? 2 : token.type === 'del' && token.raw?.startsWith('~~') ? 2 : 1
      const delimiter = token.raw?.slice(0, size) ?? null
      return helpers.applyMark(name, helpers.parseInline(token.tokens ?? []), { delimiter })
    },
    renderMarkdown(node: JSONContent, helpers, context) {
      if (name === 'code') {
        const delimiter = node.attrs?.delimiter
        const text = context.meta?.markText
        if (!delimiter || (typeof text === 'string' && text.includes(delimiter))) {
          return this.parent?.(node, helpers, context) ?? ''
        }
        const pad = node.attrs?.codePadding ? ' ' : ''
        return delimiter + pad + helpers.renderChildren(node) + pad + delimiter
      }
      const delimiter = node.attrs?.delimiter ?? SOURCE_DELIMITERS[name as keyof typeof SOURCE_DELIMITERS]
      return delimiter + helpers.renderChildren(node) + delimiter
    },
  })
}
