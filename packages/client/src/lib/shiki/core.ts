import flourite from 'flourite'
import { bundledLanguagesInfo, createHighlighter, type DecorationItem, type Highlighter, type ShikiTransformer } from 'shiki'
import { hastToHtml } from 'shiki/core'
import type { GrammarState } from 'shiki/types'

import { diffGutters, type ParsedDiffLine, parseDiffLines } from './diff'
import { addLineGutter, gutterTransformer } from './gutter'
import { theme, themeName } from './theme'

let highlighter: Highlighter | null = null
let highlighterPromise: Promise<Highlighter> | null = null

const codeLanguageIds = [
  'typescript',
  'javascript',
  'tsx',
  'jsx',
  'json',
  'jsonc',
  'css',
  'scss',
  'less',
  'postcss',
  'html',
  'csharp',
  'python',
  'bash',
  'sh',
  'zsh',
  'fish',
  'powershell',
  'yaml',
  'diff',
  'markdown',
  'sql',
  'xml',
  'java',
  'kotlin',
  'lua',
  'rust',
  'c',
  'cpp',
  'go',
  'php',
  'swift',
  'ruby',
  'dart',
]

const langRemap: Record<string, string> = {
  ts: 'typescript',
  js: 'javascript',
  py: 'python',
  cs: 'csharp',
  'c#': 'csharp',
  tw: 'less',
  tailwind: 'less',
  tailwindcss: 'less',
  yml: 'yaml',
  md: 'markdown',
  lua: 'lua',
  ps1: 'powershell',
  rs: 'rust',
  c: 'c',
  cpp: 'cpp',
  go: 'go',
  php: 'php',
  swift: 'swift',
  ruby: 'ruby',
  dart: 'dart',
}

const bundledLanguageById = new Map<string, (typeof bundledLanguagesInfo)[number]>(
  bundledLanguagesInfo.map((entry) => [entry.id, entry]),
)
const shellNames = new Map([['bash', 'Bash'], ['sh', 'Shell (sh)'], ['zsh', 'Zsh']])

function codeLanguageOption(value: string) {
  const bundled = bundledLanguageById.get(value)
  const aliases = new Set(bundled?.aliases)
  if (value === 'sh') aliases.add('shell').add('shellscript')
  for (const [alias, target] of Object.entries(langRemap)) {
    if (target === value && alias !== value) aliases.add(alias)
  }
  return {
    value,
    label: shellNames.get(value) ?? bundled?.name ?? value,
    aliases: [...aliases],
  }
}

export const codeLanguageOptions = [
  { value: 'text', label: 'Plain text', aliases: ['txt', 'plaintext'] },
  ...codeLanguageIds.map(codeLanguageOption),
]

const codeLanguageByAlias = new Map(
  codeLanguageOptions.flatMap((option) =>
    [option.value, ...option.aliases].map((alias) => [alias, option] as const)
  ),
)

export function findCodeLanguageOption(language: string) {
  return codeLanguageByAlias.get(language.toLowerCase())
}

const MAX_DETECT_CACHE = 64
const detectLanguageCache = new Map<string, string | null>()

function detectLanguage(code: string, fallback = 'typescript'): string {
  const cached = detectLanguageCache.get(code)
  if (cached !== undefined) {
    detectLanguageCache.delete(code)
    detectLanguageCache.set(code, cached)
    return cached ?? fallback
  }

  let detected: string | null = null
  try {
    const res = flourite(code, { shiki: true })
    if (res.language !== 'Unknown') detected = res.language.toLowerCase()
  } catch {
    return fallback
  }

  if (detectLanguageCache.size >= MAX_DETECT_CACHE) {
    const oldest = detectLanguageCache.keys().next().value
    if (oldest !== undefined) detectLanguageCache.delete(oldest)
  }
  detectLanguageCache.set(code, detected)
  return detected ?? fallback
}

export async function getHighlighter() {
  if (highlighter) return highlighter

  if (!highlighterPromise) {
    highlighterPromise = createHighlighter({
      themes: [theme],
      langs: codeLanguageIds,
    }).then((hl) => {
      highlighter = hl
      return hl
    })
  }

  return highlighterPromise
}

/** Reads the info string or infers a supported grammar from the code. */
export function resolveCodeLanguage(code: string, info?: string | null): string {
  const language = info?.trim().split(/\s+/, 1)[0]?.toLowerCase()
  if (language) return langRemap[language] ?? language
  if (!code.trim() || code.length > 20_000) return 'text'
  return detectLanguage(code, 'text')
}

/** Resolve to a loaded grammar, falling back to plain text for unknown langs. */
function resolveLang(hl: Highlighter, code: string, lang?: string): string {
  const requested = (lang && langRemap[lang]) || lang || detectLanguage(code)
  return hl.getLoadedLanguages().includes(requested) ? requested : 'text'
}

export async function runHighlighter(code: string, lang?: string) {
  const hl = await getHighlighter()

  try {
    return hl.codeToHtml(code, {
      lang: resolveLang(hl, code, lang),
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
    const lang = resolveLang(hl, '', language)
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

  try {
    return render(resolveLang(hl, code, lang))
  } catch (e) {
    console.warn(e)
    return render('text')
  }
}
