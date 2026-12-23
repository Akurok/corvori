import { themeName } from '@/lib/shiki/theme'
import { sourcePresentation } from '@/lib/tiptap/extensions/source-history'
import { toPmRange } from '@/lib/tiptap/interpreter-doc'
import type { Node } from '@tiptap/pm/model'
import { Plugin, PluginKey } from '@tiptap/pm/state'
import { Decoration, DecorationSet } from '@tiptap/pm/view'
import type { HighlighterCore } from 'shiki/core'

/**
 * A highlighting plugin tracks two decoration layers:
 * - `syntax`: monospace + keyword spans, rebuilt synchronously on every doc
 *   change to keep the text consistent.
 * - `colors`: Shiki token colors, rebuilt on a debounce for performance.
 * `combined` is their union, returned to the editor.
 */
export type HighlightState = {
  syntax: DecorationSet
  colors: DecorationSet
  combined: DecorationSet
  version: number
}

export type HighlightLayers = {
  /** Shiki grammar loaded on demand once syntax targets appear. */
  lang: string
  /** Synchronous layer, so typing never lags behind the monospace font. */
  syntax: (doc: Node) => DecorationSet
  /** Debounced layer, built once the async highlighter has loaded. */
  colors: (doc: Node, highlighter: HighlighterCore) => DecorationSet
}

const DEBOUNCE_MS = 80

/** Merges the Shiki color layer onto the syntax layer for one document. */
function combine(
  doc: Node,
  syntax: DecorationSet,
  colors: DecorationSet,
): DecorationSet {
  return syntax.add(doc, colors.find())
}

/** A two-layer decoration plugin shared by the syntax highlighting extensions. */
export function highlightPlugin(
  name: string,
  layers: HighlightLayers,
): Plugin<HighlightState> {
  const key = new PluginKey<HighlightState>(name)

  let hl: HighlighterCore | null = null
  let ready: Promise<HighlighterCore> | null = null

  function loadHighlighter(): Promise<HighlighterCore> {
    if (hl) return Promise.resolve(hl)
    if (!ready) {
      ready = import('@/lib/shiki/core').then(
        async ({ ensureLanguage, getHighlighter }) => {
          const resolved = await getHighlighter()
          await ensureLanguage(resolved, layers.lang)
          hl = resolved
          return resolved
        },
      )
    }
    return ready
  }

  return new Plugin<HighlightState>({
    key,
    state: {
      init: (_, editorState) => {
        const syntax = layers.syntax(editorState.doc)
        return {
          syntax,
          colors: DecorationSet.empty,
          combined: syntax,
          version: 0,
        }
      },
      apply: (tr, prev) => {
        const meta = tr.getMeta(key) as { colors: DecorationSet } | undefined
        if (!meta && !tr.docChanged) return prev
        if (!meta && tr.getMeta(sourcePresentation)) {
          return {
            syntax: prev.syntax.map(tr.mapping, tr.doc),
            colors: prev.colors.map(tr.mapping, tr.doc),
            combined: prev.combined.map(tr.mapping, tr.doc),
            version: prev.version,
          }
        }
        const syntax = tr.docChanged
          ? layers.syntax(tr.doc)
          : prev.syntax.map(tr.mapping, tr.doc)
        const colors = meta
          ? meta.colors
          : syntax === DecorationSet.empty
          ? DecorationSet.empty
          : prev.colors.map(tr.mapping, tr.doc)
        const version = tr.docChanged && !tr.getMeta(sourcePresentation)
          ? prev.version + 1
          : prev.version
        return {
          syntax,
          colors,
          combined: combine(tr.doc, syntax, colors),
          version,
        }
      },
    },
    view: (view) => {
      let timer: ReturnType<typeof setTimeout> | null = null
      let destroyed = false

      const rebuildColors = () => {
        if (destroyed || !hl) return
        const state = key.getState(view.state)
        if (!state || state.syntax === DecorationSet.empty) return
        const colors = layers.colors(view.state.doc, hl)
        view.dispatch(view.state.tr.setMeta(key, { colors }))
      }

      const schedule = (delay: number) => {
        if (timer !== null) clearTimeout(timer)
        timer = setTimeout(() => {
          timer = null
          rebuildColors()
        }, delay)
      }

      const trigger = (delay: number) => {
        const state = key.getState(view.state)
        if (!state || state.syntax === DecorationSet.empty) return
        if (hl) {
          schedule(delay)
          return
        }
        void loadHighlighter().then(() => {
          if (!destroyed) schedule(0)
        })
      }

      trigger(0)

      return {
        update: (v, prev) => {
          if (key.getState(v.state)?.version !== key.getState(prev)?.version) {
            trigger(DEBOUNCE_MS)
          }
        },
        destroy: () => {
          destroyed = true
          if (timer !== null) clearTimeout(timer)
        },
      }
    },
    props: {
      decorations: (state) => key.getState(state)?.combined,
    },
  })
}

/** Shiki token colors for a code span starting at the `from` text offset. */
export function tokenColorDecorations(
  code: string,
  from: number,
  positions: number[],
  hl: HighlighterCore,
  lang: string,
): Decoration[] {
  let lines
  try {
    lines = hl.codeToTokens(code, { lang, theme: themeName }).tokens
  } catch {
    return []
  }

  const decorations: Decoration[] = []
  let offset = from
  for (const line of lines) {
    for (const piece of line) {
      const range = toPmRange(positions, offset, offset + piece.content.length)
      if (range && piece.color) {
        decorations.push(
          Decoration.inline(range[0], range[1], {
            style: `color:${piece.color}`,
          }),
        )
      }
      offset += piece.content.length
    }
    offset += 1
  }
  return decorations
}
