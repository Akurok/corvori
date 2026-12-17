import { createHighlighterCore, hastToHtml, type HighlighterCore } from 'shiki/core'
import { createJavaScriptRegexEngine } from 'shiki/engine/javascript'
import type { DecorationItem, GrammarState, ShikiTransformer } from 'shiki/types'

import { diffGutters, type ParsedDiffLine, parseDiffLines } from './diff'
import { addLineGutter, gutterTransformer } from './gutter'
import { detectLanguage, LANGUAGE_LOADERS, normalizeCodeLanguage } from './languages'
import { theme, themeName } from './theme'

export {
  codeLanguageOptions,
  findCodeLanguageOption,
  hasLanguageLoader,
  normalizeCodeLanguage,
  resolveCodeLanguage,
} from './languages'

let highlighter: HighlighterCore | null = null
let highlighterPromise: Promise<HighlighterCore> | null = null
const loadingLanguages = new WeakMap<HighlighterCore, Map<string, Promise<string>>>()

export async function getHighlighter(): Promise<HighlighterCore> {
  if (highlighter) return highlighter

  if (!highlighterPromise) {
    highlighterPromise = createHighlighterCore({
      themes: [theme],
      langs: [],
      engine: createJavaScriptRegexEngine({ forgiving: true }),
    }).then((hl) => {
      highlighter = hl
      return hl
    })
  }

  return highlighterPromise
}

/** Lazily loads a supported grammar into `hl` on demand, returning `'text'` if unsupported. */
export async function ensureLanguage(
  hl: HighlighterCore,
  lang?: string,
): Promise<string> {
  if (!lang) return 'text'
  const canonical = normalizeCodeLanguage(lang)
  if (canonical === 'text') return 'text'
  if (hl.getLoadedLanguages().includes(canonical)) return canonical

  const loader = LANGUAGE_LOADERS[canonical]
  if (!loader) return 'text'

  let pendingByLang = loadingLanguages.get(hl)
  if (!pendingByLang) {
    pendingByLang = new Map()
    loadingLanguages.set(hl, pendingByLang)
  }

  let pending = pendingByLang.get(canonical)
  if (!pending) {
    pending = loader()
      .then(async (mod) => {
        if (!hl.getLoadedLanguages().includes(canonical)) {
          await hl.loadLanguage(mod.default)
        }
        return canonical
      })
      .catch(() => 'text')
      .finally(() => {
        pendingByLang?.delete(canonical)
      })
    pendingByLang.set(canonical, pending)
  }

  return pending
}

/** Resolve and load a grammar on demand, falling back to plain text. */
async function resolveAndLoadLang(
  hl: HighlighterCore,
  code: string,
  lang?: string,
): Promise<string> {
  const requested = lang || detectLanguage(code)
  return ensureLanguage(hl, requested)
}

export async function runHighlighter(code: string, lang?: string) {
  const hl = await getHighlighter()
  const resolved = await resolveAndLoadLang(hl, code, lang)

  try {
    return hl.codeToHtml(code, {
      lang: resolved,
      theme: themeName,
      defaultColor: false,
      transformers: [gutterTransformer],
    })
  } catch (e) {
    console.warn(e)
    return hl.codeToHtml(code, {
      lang: 'text',
      theme: themeName,
      defaultColor: false,
      transformers: [gutterTransformer],
    })
  }
}

/** Keeps the grammar state across pages without caching attachment text. */
export function createTextPreviewHighlighter(language: string) {
  let grammarState: GrammarState | undefined

  return async (complete: string | null, tail: string | null) => {
    const hl = await getHighlighter()
    const lang = await ensureLanguage(hl, language)
    const lines: string[] = []

    const highlight = (code: string) =>
      hl.codeToHast(code, {
        lang,
        theme: themeName,
        grammarState,
        transformers: [
          {
            line(node) {
              lines.push(hastToHtml(node.children))
            },
          },
        ],
      })

    if (complete !== null) {
      grammarState = hl.getLastGrammarState(highlight(complete))
    }
    if (tail !== null) highlight(tail)

    return lines
  }
}

function diffTransformer(
  lines: ParsedDiffLine[],
  gutters: string[],
): ShikiTransformer {
  return {
    name: 'diff-lines',
    pre(node) {
      this.addClassToHast(node, 'shiki-diff')
      node.properties.style += `;--code-gutter-chars:${gutters[0]?.length ?? 1}`
      this.lines.forEach((line, index) => addLineGutter(line, gutters[index]))
    },
    line(node, line) {
      const info = lines[line - 1]
      if (!info) return node
      if (info.type === 'add') this.addClassToHast(node, 'diff-add')
      else if (info.type === 'remove') this.addClassToHast(node, 'diff-remove')
      else if (info.type === 'meta') this.addClassToHast(node, 'diff-meta')
      node.properties['data-gutter'] = gutters[line - 1] ?? ''
      return node
    },
  }
}

export async function runDiffHighlighter(diff: string, lang?: string) {
  const hl = await getHighlighter()

  const { code, lines, hasHunks } = parseDiffLines(diff)
  const gutters = diffGutters(lines, hasHunks)

  const decorations: DecorationItem[] = lines.flatMap((line, index) =>
    (line.changes ?? []).map((range) => ({
      start: { line: index, character: range.start },
      end: { line: index, character: range.end },
      properties: { class: 'diff-change' },
    }))
  )

  const render = (resolved: string) =>
    hl.codeToHtml(code, {
      lang: resolved,
      theme: themeName,
      defaultColor: false,
      decorations,
      transformers: [diffTransformer(lines, gutters)],
    })

  const resolved = await resolveAndLoadLang(hl, code, lang)
  try {
    return render(resolved)
  } catch (e) {
    console.warn(e)
    return render('text')
  }
}
