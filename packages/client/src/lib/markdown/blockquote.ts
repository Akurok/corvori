import remarkGfm from 'remark-gfm'
import remarkMath from 'remark-math'
import remarkParse from 'remark-parse'
import { type Data, unified } from 'unified'

type ParseExtension = NonNullable<Data['fromMarkdownExtensions']>[number]

type QuotePrefixes = {
  count: number
  end: number
}

const parser = unified().use(remarkParse).use(remarkGfm).use(remarkMath)
const QUOTE_OPENER = /^[\t ]*(?:(?:[-+*]|\d{1,9}[.)])[\t ]+)*>/m

/** Ends each quote level when a line drops its `>` marker. */
export function separateQuoteLines(markdown: string): string {
  if (!QUOTE_OPENER.test(markdown) || !/[\r\n]/.test(markdown)) return markdown

  const prefixes = new Map<number, QuotePrefixes>()
  const depthChanges = new Map<number, number>()
  const observeQuotes: ParseExtension = {
    afterExit(token) {
      const { start, end } = token
      if (token.type === 'blockQuotePrefix') {
        const count = (prefixes.get(start.line)?.count ?? 0) + 1
        prefixes.set(start.line, { count, end: end.offset })
      } else if (token.type === 'blockQuote') {
        changeDepth(start.line, 1)
        changeDepth(end.line + 1, -1)
      }
    },
  }
  function changeDepth(line: number, change: number) {
    depthChanges.set(line, (depthChanges.get(line) ?? 0) + change)
  }
  parser().data('fromMarkdownExtensions', [observeQuotes]).parse(markdown)

  return prefixes.size
    ? insertQuoteSeparators(markdown, prefixes, depthChanges)
    : markdown
}

/** Inserts a separator only where the parser consumed a lazy continuation. */
function insertQuoteSeparators(
  markdown: string,
  prefixes: Map<number, QuotePrefixes>,
  depthChanges: Map<number, number>,
): string {
  let depth = 0
  let previousCount = 0
  let start = 0
  let line = 1
  let lineEnding = '\n'
  let output = ''
  for (const newline of markdown.matchAll(/\r\n|\r|\n|$/g)) {
    const prefix = prefixes.get(line)
    const count = prefix?.count ?? 0
    depth += depthChanges.get(line) ?? 0
    if (count < depth && count < previousCount) {
      // Keep any outer quote levels open across the inserted separator.
      if (prefix) output += markdown.slice(start, prefix.end).trimEnd()
      output += lineEnding
    }
    const end = newline.index + newline[0].length
    output += markdown.slice(start, end)
    start = end
    previousCount = count
    lineEnding = newline[0]
    line++
  }
  return output
}
