import { resolveCodeLanguage } from '@/lib/shiki/core'
import { sourcePresentation } from '@/lib/tiptap/extensions/source-history'
import type { Node } from '@tiptap/pm/model'
import { Plugin, PluginKey } from '@tiptap/pm/state'
import { Decoration, DecorationSet } from '@tiptap/pm/view'
import type { BundledLanguage, Highlighter, SpecialLanguage } from 'shiki'

import type { CodeBlockShikiOptions } from './code-block-shiki'

type Token = { from: number; to: number; style: string }
type Options = Pick<CodeBlockShikiOptions, 'highlighter' | 'themes' | 'debounce'>
type CodeBlockHighlightState = { decorations: DecorationSet; version: number }
const key = new PluginKey<CodeBlockHighlightState>('codeBlockShiki')
const MAX_CODE_LENGTH = 20_000

/** Caches token offsets by immutable code node so moving it only shifts positions. */
export function codeBlockHighlight(options: Options): Plugin<CodeBlockHighlightState> {
  const cache = new WeakMap<Node, Token[]>()

  return new Plugin({
    key,
    state: {
      init: () => ({ decorations: DecorationSet.empty, version: 0 }),
      apply: (tr, prev) => {
        const next = tr.getMeta(key) as DecorationSet | undefined
        if (next) return { decorations: next, version: prev.version }
        if (!tr.docChanged) return prev
        return {
          decorations: prev.decorations.map(tr.mapping, tr.doc),
          version: tr.getMeta(sourcePresentation) ? prev.version : prev.version + 1,
        }
      },
    },
    props: { decorations: (state) => key.getState(state)?.decorations },
    view(view) {
      let highlighter: Highlighter | null = null
      let timer: ReturnType<typeof setTimeout> | undefined
      let destroyed = false

      function schedule(delay: number) {
        clearTimeout(timer)
        if (!highlighter || destroyed) return
        const hl = highlighter
        timer = setTimeout(() => {
          const { doc, tr } = view.state
          const decorations = highlightDocument(doc, hl, options, cache)
          view.dispatch(tr.setMeta(key, decorations))
        }, delay)
      }

      void Promise.resolve(options.highlighter).then((hl) => {
        highlighter = hl
        schedule(0)
      }).catch(() => undefined)

      return {
        update(view, prev) {
          if (key.getState(view.state)?.version !== key.getState(prev)?.version) {
            schedule(options.debounce)
          }
        },
        destroy() {
          destroyed = true
          clearTimeout(timer)
        },
      }
    },
  })
}

function highlightDocument(
  doc: Node,
  hl: Highlighter,
  options: Options,
  cache: WeakMap<Node, Token[]>,
): DecorationSet {
  const decorations: Decoration[] = []
  doc.descendants((node, pos) => {
    if (node.type.name !== 'codeBlock') return
    if (node.content.size > MAX_CODE_LENGTH) return false

    let tokens = cache.get(node)
    if (!tokens) {
      const language = resolveCodeLanguage(node.textContent, node.attrs.language)
      const lang = hl.getLoadedLanguages().find((name) => name === language) as
        | BundledLanguage
        | undefined
      tokens = tokenize(hl, node.textContent, lang ?? 'text', options.themes)
      cache.set(node, tokens)
    }
    for (const { from, to, style } of tokens) {
      decorations.push(Decoration.inline(pos + 1 + from, pos + 1 + to, { style }))
    }
    return false
  })
  return DecorationSet.create(doc, decorations)
}

function tokenize(
  hl: Highlighter,
  code: string,
  lang: BundledLanguage | SpecialLanguage,
  themes: Options['themes'],
): Token[] {
  try {
    const { tokens } = hl.codeToTokens(code, themes
      ? { lang, themes }
      : { lang, theme: hl.getLoadedThemes()[0] })
    const spans: Token[] = []
    let offset = 0

    for (const [index, line] of tokens.entries()) {
      if (index > 0) offset += code.startsWith('\r\n', offset) ? 2 : 1
      for (const token of line) {
        const to = offset + token.content.length
        const style = tokenStyle(token)
        if (style && to > offset) spans.push({ from: offset, to, style })
        offset = to
      }
    }
    return spans
  } catch {
    return []
  }
}

function tokenStyle(token: { htmlStyle?: Record<string, string>; color?: string }) {
  if (!token.htmlStyle) return token.color && `color:${token.color}`
  return Object.entries(token.htmlStyle).map(([key, value]) => `${key}:${value}`).join(
    ';',
  )
}
