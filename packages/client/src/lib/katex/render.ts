import type katex from 'katex'

type KatexModule = typeof katex

let katexModule: KatexModule | null = null
let katexPromise: Promise<KatexModule> | null = null

const cache = new Map<string, string>()
const MAX_ENTRIES = 1000

/** Returns whether the KaTeX chunk has finished loading. */
export function isKatexLoaded(): boolean {
  return katexModule !== null
}

/** Loads KaTeX on demand, deduplicating concurrent requests. */
export function loadKatex(): Promise<KatexModule> {
  if (katexModule) return Promise.resolve(katexModule)
  if (!katexPromise) {
    katexPromise = import('katex')
      .then((mod) => {
        katexModule = mod.default
        return katexModule
      })
      .catch((error) => {
        katexPromise = null
        throw error
      })
  }
  return katexPromise
}

/** Renders LaTeX HTML synchronously once KaTeX is loaded, else returns escaped source. */
export function renderMathHtml(latex: string, display: boolean): string {
  // Normalize so the viewer and editor use the same cache key despite
  // whitespace differences
  const normalized = latex.trim()
  if (!katexModule) return escapeHtml(normalized)

  const key = (display ? 'd:' : 'i:') + normalized
  const cached = cache.get(key)
  if (cached !== undefined) return cached

  let html: string
  try {
    html = katexModule.renderToString(normalized, {
      displayMode: display,
      throwOnError: false,
    })
  } catch {
    html = escapeHtml(normalized)
  }

  if (cache.size >= MAX_ENTRIES) {
    cache.delete(cache.keys().next().value!)
  }
  cache.set(key, html)
  return html
}

function escapeHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}
