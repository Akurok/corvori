import flourite from 'flourite'
import type { LanguageRegistration } from 'shiki/types'

export type CodeLanguageOption = {
  value: string
  label: string
  aliases: string[]
}

export type LanguageLoader = () => Promise<{ default: LanguageRegistration[] }>

export const codeLanguageOptions: CodeLanguageOption[] = [
  { value: 'text', label: 'Plain text', aliases: ['txt', 'plaintext'] },
  { value: 'typescript', label: 'TypeScript', aliases: ['ts', 'cts', 'mts'] },
  { value: 'javascript', label: 'JavaScript', aliases: ['js', 'cjs', 'mjs'] },
  { value: 'tsx', label: 'TSX', aliases: [] },
  { value: 'jsx', label: 'JSX', aliases: [] },
  { value: 'json', label: 'JSON', aliases: [] },
  { value: 'jsonc', label: 'JSON with Comments', aliases: [] },
  { value: 'css', label: 'CSS', aliases: [] },
  { value: 'scss', label: 'SCSS', aliases: [] },
  { value: 'less', label: 'Less', aliases: ['tw', 'tailwind', 'tailwindcss'] },
  { value: 'postcss', label: 'PostCSS', aliases: [] },
  { value: 'html', label: 'HTML', aliases: [] },
  { value: 'csharp', label: 'C#', aliases: ['c#', 'cs'] },
  { value: 'python', label: 'Python', aliases: ['py'] },
  { value: 'bash', label: 'Bash', aliases: [] },
  { value: 'sh', label: 'Shell (sh)', aliases: ['shell', 'shellscript'] },
  { value: 'zsh', label: 'Zsh', aliases: [] },
  { value: 'fish', label: 'Fish', aliases: [] },
  { value: 'powershell', label: 'PowerShell', aliases: ['ps', 'ps1', 'pwsh'] },
  { value: 'yaml', label: 'YAML', aliases: ['yml'] },
  { value: 'diff', label: 'Diff', aliases: [] },
  { value: 'markdown', label: 'Markdown', aliases: ['md'] },
  { value: 'sql', label: 'SQL', aliases: [] },
  { value: 'xml', label: 'XML', aliases: [] },
  { value: 'java', label: 'Java', aliases: [] },
  { value: 'kotlin', label: 'Kotlin', aliases: ['kt', 'kts'] },
  { value: 'lua', label: 'Lua', aliases: [] },
  { value: 'rust', label: 'Rust', aliases: ['rs'] },
  { value: 'c', label: 'C', aliases: [] },
  { value: 'cpp', label: 'C++', aliases: ['c++'] },
  { value: 'go', label: 'Go', aliases: [] },
  { value: 'php', label: 'PHP', aliases: [] },
  { value: 'swift', label: 'Swift', aliases: [] },
  { value: 'ruby', label: 'Ruby', aliases: ['rb'] },
  { value: 'dart', label: 'Dart', aliases: [] },
]

export const LANGUAGE_LOADERS: Record<string, LanguageLoader> = {
  typescript: () => import('shiki/langs/typescript.mjs'),
  javascript: () => import('shiki/langs/javascript.mjs'),
  tsx: () => import('shiki/langs/tsx.mjs'),
  jsx: () => import('shiki/langs/jsx.mjs'),
  json: () => import('shiki/langs/json.mjs'),
  jsonc: () => import('shiki/langs/jsonc.mjs'),
  css: () => import('shiki/langs/css.mjs'),
  scss: () => import('shiki/langs/scss.mjs'),
  less: () => import('shiki/langs/less.mjs'),
  postcss: () => import('shiki/langs/postcss.mjs'),
  html: () => import('shiki/langs/html.mjs'),
  csharp: () => import('shiki/langs/csharp.mjs'),
  python: () => import('shiki/langs/python.mjs'),
  bash: () => import('shiki/langs/bash.mjs'),
  sh: () => import('shiki/langs/sh.mjs'),
  zsh: () => import('shiki/langs/zsh.mjs'),
  fish: () => import('shiki/langs/fish.mjs'),
  powershell: () => import('shiki/langs/powershell.mjs'),
  yaml: () => import('shiki/langs/yaml.mjs'),
  diff: () => import('shiki/langs/diff.mjs'),
  markdown: () => import('shiki/langs/markdown.mjs'),
  sql: () => import('shiki/langs/sql.mjs'),
  xml: () => import('shiki/langs/xml.mjs'),
  java: () => import('shiki/langs/java.mjs'),
  kotlin: () => import('shiki/langs/kotlin.mjs'),
  lua: () => import('shiki/langs/lua.mjs'),
  rust: () => import('shiki/langs/rust.mjs'),
  c: () => import('shiki/langs/c.mjs'),
  cpp: () => import('shiki/langs/cpp.mjs'),
  go: () => import('shiki/langs/go.mjs'),
  php: () => import('shiki/langs/php.mjs'),
  swift: () => import('shiki/langs/swift.mjs'),
  ruby: () => import('shiki/langs/ruby.mjs'),
  dart: () => import('shiki/langs/dart.mjs'),
}

const codeLanguageByAlias = new Map(
  codeLanguageOptions.flatMap((option) =>
    [option.value, ...option.aliases].map((alias) => [alias, option] as const)
  ),
)

export function findCodeLanguageOption(language: string) {
  return codeLanguageByAlias.get(language.toLowerCase())
}

/** Maps a language identifier or alias to its canonical supported grammar id. */
export function normalizeCodeLanguage(language: string): string {
  const lower = language.toLowerCase()
  return codeLanguageByAlias.get(lower)?.value ?? lower
}

export function hasLanguageLoader(language: string): boolean {
  return Object.hasOwn(LANGUAGE_LOADERS, normalizeCodeLanguage(language))
}

const MAX_DETECT_CACHE = 64
const detectLanguageCache = new Map<string, string | null>()

export function detectLanguage(code: string, fallback = 'typescript'): string {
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

/** Reads the info string or infers a supported grammar from the code. */
export function resolveCodeLanguage(code: string, info?: string | null): string {
  const language = info?.trim().split(/\s+/, 1)[0]?.toLowerCase()
  if (language) return normalizeCodeLanguage(language)
  if (!code.trim() || code.length > 20_000) return 'text'
  return normalizeCodeLanguage(detectLanguage(code, 'text'))
}
