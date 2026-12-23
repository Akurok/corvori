import { hasLanguageLoader, normalizeCodeLanguage, resolveCodeLanguage } from '@/lib/shiki/languages'
import { sourcePresentation } from '@/lib/tiptap/extensions/source-history'
import type { Node } from '@tiptap/pm/model'
import { Plugin, PluginKey } from '@tiptap/pm/state'
import { Decoration, DecorationSet } from '@tiptap/pm/view'
import type { HighlighterCore } from 'shiki/core'

import type { CodeBlockShikiOptions } from './code-block-shiki'

type Token = { from: number; to: number; style: string }
type Options = Pick<CodeBlockShikiOptions, 'highlighter' | 'themes' | 'debounce'>
type CodeBlockHighlightState = { decorations: DecorationSet; version: number }
const key = new PluginKey<CodeBlockHighlightState>('codeBlockShiki')
const MAX_CODE_LENGTH = 20_000

/** Caches token offsets by immutable code node so moving it only shifts positions. */
export function codeBlockHighlight(
  options: Options,
): Plugin<CodeBlockHighlightState> {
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
          version: tr.getMeta(sourcePresentation)
            ? prev.version
            : prev.version + 1,
        }
      },
    },
    props: { decorations: (state) => key.getState(state)?.decorations },
    view(view) {
      let highlighter: HighlighterCore | null = null
      let highlighterLoading: Promise<void> | null = null
      let timer: ReturnType<typeof setTimeout> | undefined
      let destroyed = false
      const pendingLangs = new Set<string>()

      function ensureHighlighter() {
        if (highlighter || highlighterLoading || !options.highlighter) return
        const source = typeof options.highlighter === 'function'
          ? options.highlighter()
          : options.highlighter
        highlighterLoading = Promise.resolve(source)
          .then((hl) => {
            highlighter = hl
            if (!destroyed) schedule(0)
          })
          .catch(() => {
            highlighterLoading = null
          })
      }

      function loadMissingLanguages(
        hl: HighlighterCore,
        missing: Set<string>,
      ) {
        const toLoad = [...missing].filter((lang) => !pendingLangs.has(lang))
        if (toLoad.length === 0) return
        for (const lang of toLoad) pendingLangs.add(lang)

        void import('@/lib/shiki/core')
          .then(({ ensureLanguage }) =>
            Promise.all(toLoad.map((lang) => ensureLanguage(hl, lang)))
          )
          .then(() => {
            for (const lang of toLoad) pendingLangs.delete(lang)
            if (!destroyed) schedule(0)
          })
      }

      function schedule(delay: number) {
        clearTimeout(timer)
        if (destroyed) return
        if (!docHasCodeBlock(view.state.doc)) {
          const current = key.getState(view.state)?.decorations
          if (current && current !== DecorationSet.empty) {
            view.dispatch(view.state.tr.setMeta(key, DecorationSet.empty))
          }
          return
        }
        if (!highlighter) {
          ensureHighlighter()
          return
        }
        const hl = highlighter
        timer = setTimeout(() => {
          if (destroyed) return
          const { doc, tr } = view.state
          const { decorations, missing } = highlightDocument(
            doc,
            hl,
            options,
            cache,
          )
          view.dispatch(tr.setMeta(key, decorations))
          if (missing.size > 0) loadMissingLanguages(hl, missing)
        }, delay)
      }

      if (docHasCodeBlock(view.state.doc)) {
        ensureHighlighter()
      }

      return {
        update(view, prev) {
          if (
            key.getState(view.state)?.version !== key.getState(prev)?.version
          ) {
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

function docHasCodeBlock(doc: Node): boolean {
  let found = false
  doc.descendants((node) => {
    if (found) return false
    if (node.type.name === 'codeBlock') {
      found = true
      return false
    }
    return undefined
  })
  return found
}

function highlightDocument(
  doc: Node,
  hl: HighlighterCore,
  options: Options,
  cache: WeakMap<Node, Token[]>,
): { decorations: DecorationSet; missing: Set<string> } {
  const decorations: Decoration[] = []
  const missing = new Set<string>()
  const loaded = new Set(hl.getLoadedLanguages())

  doc.descendants((node, pos) => {
    if (node.type.name !== 'codeBlock') return
    if (node.content.size > MAX_CODE_LENGTH) return false

    let tokens = cache.get(node)
    if (!tokens) {
      const language = normalizeCodeLanguage(
        resolveCodeLanguage(node.textContent, node.attrs.language),
      )
      if (!loaded.has(language) && hasLanguageLoader(language)) {
        missing.add(language)
        return false
      }
      const lang = loaded.has(language) ? language : 'text'
      tokens = tokenize(hl, node.textContent, lang, options.themes)
      cache.set(node, tokens)
    }
    for (const { from, to, style } of tokens) {
      decorations.push(
        Decoration.inline(pos + 1 + from, pos + 1 + to, { style }),
      )
    }
    return false
  })
  return { decorations: DecorationSet.create(doc, decorations), missing }
}

function tokenize(
  hl: HighlighterCore,
  code: string,
  lang: string,
  themes: Options['themes'],
): Token[] {
  try {
    const { tokens } = hl.codeToTokens(
      code,
      themes ? { lang, themes } : { lang, theme: hl.getLoadedThemes()[0] },
    )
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

function tokenStyle(token: {
  htmlStyle?: Record<string, string>
  color?: string
}) {
  if (!token.htmlStyle) return token.color && `color:${token.color}`
  return Object.entries(token.htmlStyle)
    .map(([key, value]) => `${key}:${value}`)
    .join(';')
}
