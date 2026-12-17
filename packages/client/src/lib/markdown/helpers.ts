export function parseTitle(content: string): string | null {
  return content.match(/# (.+)/)?.[1] || null
}

export function visitAttachments(
  content: string,
  replacer: (alt: string, name: string) => Promise<string | undefined>,
): Promise<string>

export function visitAttachments(
  content: string,
  replacer: (alt: string, name: string) => string | undefined,
): string

export function visitAttachments(
  content: string,
  replacer: (
    alt: string,
    name: string,
  ) => string | undefined | Promise<string | undefined>,
): string | Promise<string> {
  const parts = content.split(/(!\[.*?\]\(.*?\))/g)

  const results = parts.map((v) => {
    const match = v.match(/(!\[(.*?)\])\(<?(.*?)>?\)/)
    if (match?.[3]) {
      const alt = match[2]
      const name = match[3].replace(/^\.?\//, '')
      const replacement = replacer(alt, name)

      if (replacement instanceof Promise) {
        return replacement.then((r) => (r ? `${match[1]}(${r})` : v))
      }

      if (!replacement) {
        return v
      }
      return `${match[1]}(${replacement})`
    }
    return v
  })

  if (results.some((r) => r instanceof Promise)) {
    return Promise.all(results).then((resolved) => resolved.join(''))
  }

  return results.join('')
}

/**
 * Rewrites LaTeX-style math delimiters to the dollar forms our pipeline
 * understands:
 * - `\[ … \]` → `$$ … $$` (display)
 * - `\( … \)` → `$ … $` (inline)
 */
export function normalizeMathDelimiters(source: string): string {
  return source.replace(
    /(```[\s\S]*?```|~~~[\s\S]*?~~~|`+[^`]*?`+)|\\\[([\s\S]+?)\\\]|\\\((.+?)\\\)/g,
    (match, code, display, inline) => {
      if (code != null) return match
      if (display != null) return `$$${display}$$`
      return `$${inline}$`
    },
  )
}

export function stripMarkdown(markdown: string): string {
  return markdown
    .replace(/```[\s\S]*?```/g, '')
    .replace(/^#+.*$/gm, '')
    .replace(/!\[.*?\]\(.*?\)/g, '')
    .replace(/\[(.*?)\]\(.*?\)/g, '$1')
    .replace(/[*_~]{1,3}(.*?)[*_~]{1,3}/g, '$1')
    .replace(/`(.*?)`/g, '$1')
    .replace(/^\s*>+/gm, '')
    .replace(/^[*-]{3,}$/gm, '')
    .replace(/[\\\n]/g, ' ')
    .replace(/\s+/g, ' ')
}

export function autoCloseMarkdown(
  text: string,
  precedingText?: string,
): string {
  let result = text

  const inCodeBlockFromPreceding = precedingText != null && isInCodeBlock(precedingText)

  if (inCodeBlockFromPreceding || isInCodeBlock(result)) {
    if (!result.endsWith('\n')) {
      result += '\n'
    }
    result += '```'
    return result
  }

  const boldMatches = result.match(/\*\*/g)
  if (boldMatches && boldMatches.length % 2 !== 0) {
    // Trim to avoid flickering rendering when a whitespace is added
    const trimmed = result.trimEnd()
    const trailing = result.slice(trimmed.length)
    result = trimmed + '**' + trailing
  }

  const textWithoutBlocks = result.replace(/```[\s\S]*?```/g, '')
  const tickMatches = textWithoutBlocks.match(/`/g)
  if (tickMatches && tickMatches.length % 2 !== 0) {
    result += '`'
  }

  const straightQuoteMatches = textWithoutBlocks.match(/”/g)
  if (straightQuoteMatches && straightQuoteMatches.length % 2 !== 0) {
    result += '”'
  }

  const openCurly = (textWithoutBlocks.match(/”/g) ?? []).length
  const closeCurly = (textWithoutBlocks.match(/”/g) ?? []).length
  if (openCurly > closeCurly) {
    result += '”'
  }

  return result
}

export function isInCodeBlock(text: string): boolean {
  let inCode = false
  let index = text.indexOf('```')
  while (index !== -1) {
    inCode = !inCode
    index = text.indexOf('```', index + 3)
  }
  return inCode
}

/** Splits markdown at the last paragraph break outside any fenced code block. */
export function splitAtLastBlock(
  text: string,
): [preceding: string, tail: string] {
  const lastBreak = text.lastIndexOf('\n\n')
  if (lastBreak === -1) return ['', text]

  const fences: number[] = []
  let index = text.indexOf('```')
  while (index !== -1 && index < lastBreak) {
    fences.push(index)
    index = text.indexOf('```', index + 3)
  }

  if (fences.length % 2 === 0) {
    return [text.slice(0, lastBreak + 2), text.slice(lastBreak + 2)]
  }

  // lastBreak lies inside the unclosed fence opened at fences[2 * k].
  let k = (fences.length - 1) >> 1
  let searchFrom = fences[2 * k]! - 2
  while (k >= 0 && searchFrom >= 0) {
    const pos = text.lastIndexOf('\n\n', searchFrom)
    if (pos === -1) return ['', text]

    while (k > 0 && pos < fences[2 * k - 1]! + 3) {
      k--
    }
    if (pos < fences[2 * k]!) {
      return [text.slice(0, pos + 2), text.slice(pos + 2)]
    }
    searchFrom = fences[2 * k]! - 2
  }
  return ['', text]
}
